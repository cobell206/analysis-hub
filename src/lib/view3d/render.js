// WebGL lighting and presentation, with a timed setup-only ambient occlusion pass.
import {
  BufferAttribute, BufferGeometry, Color, DepthTexture, DirectionalLight, EdgesGeometry, Group, HalfFloatType,
  LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial, NoToneMapping, PCFShadowMap, Plane, PlaneGeometry,
  PMREMGenerator, ShaderMaterial, SRGBColorSpace, UnsignedIntType, Vector3, WebGLRenderer, WebGLRenderTarget,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { parsePRT1 } from './math.js';

function vignette() {
  const material = new ShaderMaterial({ depthTest: false, depthWrite: false,
    uniforms: { centre: { value: new Color() }, edge: { value: new Color() } },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 1.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 centre;
      uniform vec3 edge;
      varying vec2 vUv;
      void main() {
        float r = length((vUv - vec2(0.49, 0.55)) * vec2(1.25, 1.10));
        vec3 color = mix(centre, edge, smoothstep(0.06, 0.78, r));
        float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        // Convert one sRGB code step to linear light so the dither survives the AO path too.
        float stepSize = max(0.0774, 2.275 * pow(color.g, 0.5833)) / 255.0;
        gl_FragColor = vec4(color + (2.0 * noise - 1.0) * stepSize, 1.0);
        #include <colorspace_fragment>
      }
    ` });
  const mesh = new Mesh(new PlaneGeometry(2, 2), material);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  return mesh;
}

// Reuse the rendered depth and run AO at half the drawing-buffer dimensions.
class DuctAO extends GTAOPass {
  setSize(width, height) { super.setSize(Math.ceil(width / 2), Math.ceil(height / 2)); }
  dispose() {
    super.dispose();
    this.gtaoMaterial.dispose();
    this.blendMaterial.dispose();
  }
}

function createComposer(renderer, scene, camera, samples) {
  const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples,
    depthTexture: new DepthTexture(1, 1, UnsignedIntType) });
  const composer = new EffectComposer(renderer, target), output = new OutputPass();
  const ao = new DuctAO(scene, camera, 1, 1, { depthTexture: composer.readBuffer.depthTexture },
    { samples: 8, distanceFallOff: 0.65 }, { samples: 8, radius: 3 });
  ao.blendIntensity = 0.21;
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(ao);
  composer.addPass(output);
  return { composer, ao, dispose() { ao.dispose(); output.dispose(); composer.dispose(); } };
}

export function createRendering(scene, camera, world) {
  const renderer = new WebGLRenderer({ antialias: true, powerPreference: 'default' });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NoToneMapping;
  renderer.localClippingEnabled = true;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;

  const background = vignette(), key = new DirectionalLight(0xfff8ef, 1.5);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.radius = 7;
  key.shadow.bias = -0.00012;
  scene.add(background, key, key.target);

  const part = new Group(), clip = new Plane(new Vector3(0, 1, 0));
  const surface = new MeshStandardMaterial({ color: 0xc5c8cc, roughness: 0.5, metalness: 0.7,
    flatShading: true, envMapIntensity: 1.05, clipShadows: true,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 });
  surface.envMapRotation.y = 0.26;
  const outline = new LineBasicMaterial({ color: 0x1d2329, transparent: true, opacity: 0.54, depthWrite: false });
  const mesh = new Mesh(new BufferGeometry(), surface), edges = new LineSegments(new BufferGeometry(), outline);
  mesh.castShadow = true;
  part.visible = false;
  part.add(mesh, edges);
  world.add(part);

  const gl = renderer.getContext(), timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const canUseAO = renderer.extensions.has('EXT_color_buffer_float');
  const samples = canUseAO ? Math.min(4, gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES)[0] ?? 0) : 0;
  let environment, fx, query, slow = false, warm = false, width = 1, height = 1, pixelRatio = 1;

  function disableAO() {
    slow = true;
    if (query) gl.deleteQuery(query);
    query = null;
    fx?.dispose();
    fx = null;
  }

  return {
    renderer, part,
    setPart(buffer) {
      const geometry = new BufferGeometry();
      let edgeGeometry;
      if (buffer) {
        geometry.setAttribute('position', new BufferAttribute(parsePRT1(buffer), 3));
        geometry.computeVertexNormals();
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        edgeGeometry = new EdgesGeometry(geometry, 30);
        if (!environment) {
          const room = new RoomEnvironment(), generator = new PMREMGenerator(renderer);
          environment = generator.fromScene(room, 0.09, 0.1, 100, { size: 128 });
          surface.envMap = environment.texture;
          surface.needsUpdate = true;
          generator.dispose();
          room.dispose();
        }
        const scale = Math.max(geometry.boundingSphere.radius, 0.1), shadowCamera = key.shadow.camera;
        key.position.set(-1.7, 3.5, 0.9).multiplyScalar(scale);
        shadowCamera.left = shadowCamera.bottom = -1.9 * scale;
        shadowCamera.right = shadowCamera.top = 1.9 * scale;
        shadowCamera.near = 0.1 * scale;
        shadowCamera.far = 7 * scale;
        shadowCamera.updateProjectionMatrix();
      }
      mesh.geometry.dispose();
      edges.geometry.dispose();
      mesh.geometry = geometry;
      edges.geometry = edgeGeometry ?? new BufferGeometry();
      renderer.shadowMap.needsUpdate = true;
      return geometry.boundingBox;
    },
    setFloor(z) {
      const constant = -(z ?? 0);
      if ((z !== null) !== Boolean(surface.clippingPlanes?.length)) {
        surface.clippingPlanes = outline.clippingPlanes = z === null ? [] : [clip];
        surface.needsUpdate = outline.needsUpdate = true;
        renderer.shadowMap.needsUpdate = true;
      }
      if (clip.constant !== constant) renderer.shadowMap.needsUpdate = true;
      clip.constant = constant;
    },
    // The ground is the page's own: a tile's sheet at the centre, the paper behind the tiles at the edge.
    setTheme(theme, sheet, paper) {
      const dark = theme === 'dark';
      background.material.uniforms.centre.value.set(sheet);
      background.material.uniforms.edge.value.set(paper);
      surface.color.setHex(dark ? 0xc5c8cc : 0xb9bcc0);
      surface.envMapIntensity = dark ? 1.05 : 0.84;
    },
    resize(w, h, ratio) {
      width = w; height = h; pixelRatio = ratio;
      if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
      renderer.setSize(w, h, false);
      fx?.composer.setPixelRatio(ratio);
      fx?.composer.setSize(w, h);
    },
    poll() {
      if (query && gl.isContextLost()) { disableAO(); return false; }
      if (!query || !gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return false;
      const ms = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
      const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT);
      gl.deleteQuery(query);
      query = null;
      if (!disjoint && ms > 25) disableAO();
      return slow;
    },
    get measuring() { return Boolean(query); },
    draw(dt, radius, frameMs) {
      if (fx && warm && !timer && frameMs > 25) disableAO();
      if (!radius || !samples || slow || gl.isContextLost()) {
        renderer.render(scene, camera);
        return false;
      }
      if (!fx) {
        fx = createComposer(renderer, scene, camera, samples);
        fx.composer.setPixelRatio(pixelRatio);
        fx.composer.setSize(width, height);
      }
      fx.ao.updateGtaoMaterial({ radius, thickness: radius * 0.6 });
      const begin = performance.now(), measure = warm && timer && !query;
      if (measure) {
        query = gl.createQuery();
        if (query) gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
      }
      fx.composer.render(dt);
      if (measure && query) gl.endQuery(timer.TIME_ELAPSED_EXT);
      if (warm && performance.now() - begin > 25) { disableAO(); return true; }
      warm = true;
      return false;
    },
    dispose() {
      disableAO();
      environment?.dispose();
      key.shadow.dispose();
      scene.remove(background, key, key.target);
      world.remove(part);
      for (const object of [mesh, edges, background]) { object.geometry.dispose(); object.material.dispose(); }
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
