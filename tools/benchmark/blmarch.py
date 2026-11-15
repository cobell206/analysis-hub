# Boundary-layer marching solution: simultaneously developing laminar flow between parallel plates.
# Nondim: Y=y/b (wall at 0, centreline 0.5), X = x/(b Re_b), u=u/U, v = v Re_b/U, p = p/(rho U^2)
import numpy as np, sys, json
from scipy.linalg import solve_banded
def run(Pr, Xend=2.0, NY=400, X0=1e-7, growth=1.006, bc='T', developed=False):
    # grid clustered at wall
    s=np.linspace(0,1,NY+1); beta=1.03
    Y=0.5*((beta+1)-(beta-1)*((beta+1)/(beta-1))**(1-s))/(((beta+1)/(beta-1))**(1-s)+1)
    Y[0]=0; Y[-1]=0.5
    N=NY+1
    u=np.ones(N); u[0]=0; v=np.zeros(N); th=np.ones(N)  # theta=(T-Tw)/(Tin-Tw) for T ; for H: theta=(T-Tin) k/(q b)
    if developed: u=6*Y*(1-Y)
    if bc=='H': th=np.zeros(N)
    else: th[0]=0
    hm=np.diff(Y)  # h[j]=Y[j+1]-Y[j]
    X=0.0; dX=X0; out=[]; p=0.0
    trap=lambda f: np.sum(0.5*(f[1:]+f[:-1])*hm)
    def tri(uc,vc,dX,diff,rhs_extra,wallbc,phi_old):
        # solve uc*(phi-phi_old)/dX + vc*dphi/dY = diff*d2phi/dY2 + rhs_extra ; returns phi
        ab=np.zeros((3,N)); b=np.zeros(N)
        for j in range(1,N-1):
            hm_,hp_=hm[j-1],hm[j]
            a_m= 2*diff/(hm_*(hm_+hp_)); a_p=2*diff/(hp_*(hm_+hp_))
            # upwind for v
            if vc[j]>0: cm=-vc[j]/hm_; cc=vc[j]/hm_; cp_=0
            else: cm=0; cc=-vc[j]/hp_; cp_=vc[j]/hp_
            ab[2,j-1]=cm-a_m; ab[1,j]=uc[j]/dX+cc+a_m+a_p; ab[0,j+1]=cp_-a_p
            b[j]=uc[j]/dX*phi_old[j]+rhs_extra[j]
        # centreline symmetry: ghost => d2phi/dY2 = 2(phi[N-2]-phi[N-1])/h^2
        h_=hm[-1]; ab[1,N-1]=uc[N-1]/dX+2*diff/h_**2; ab[2,N-2]=-2*diff/h_**2; b[N-1]=uc[N-1]/dX*phi_old[N-1]+rhs_extra[N-1]
        if wallbc[0]=='D': ab[1,0]=1; ab[0,1]=0; b[0]=wallbc[1]
        else: # Neumann: (phi1-phi0)/h0 = g  (first order) -> use 2nd-order one-sided via half-cell balance
            h0=hm[0]; ab[1,0]=uc[1]*0+diff/h0; ab[0,1]=-diff/h0; b[0]=-diff*wallbc[1]  # -dphi/dY*diff = flux => diff*(phi0-phi1)/h0 = -diff*g
        return solve_banded((1,1),ab,b)
    while X<Xend:
        ones=np.ones(N); zeros=np.zeros(N)
        if not developed:
            ua=tri(u,v,dX,1.0,zeros,('D',0.0),u)
            ub=tri(u,v,dX,1.0,-ones,('D',0.0),zeros)   # response to unit dp/dX
            dpdx=(0.5-trap(ua))/trap(ub)
            un=ua+dpdx*ub
            # continuity: v_j = -int_0^Y du/dX dY
            dudx=(un-u)/dX
            vn=np.zeros(N); vn[1:]=-np.cumsum(0.5*(dudx[1:]+dudx[:-1])*hm)
            p+=dpdx*dX
        else: un=u; vn=v
        if bc=='T': thn=tri(un,vn,dX,1.0/Pr,zeros,('D',0.0),th)
        else: thn=tri(un,vn,dX,1.0/Pr,zeros,('N',-1.0),th)   # dtheta/dY = -1 at wall (flux into fluid)
        u,v,th=un,vn,thn; X+=dX; dX*=growth
        thb=trap(u*th)/0.5
        xs=X/(4*Pr)
        if bc=='T':
            Num=-np.log(thb)/(4*xs)
            # local: wall gradient (2nd order one-sided)
            h0,h1=hm[0],hm[1]; g=(-(2*h0+h1)/(h0*(h0+h1))*th[0]+(h0+h1)/(h0*h1)*th[1]-h0/(h1*(h0+h1))*th[2])
            Nux=2*g/thb
        else:
            Nux=2/(th[0]-thb); Num=np.nan
        out.append((X,xs,Num,Nux,-p,thb))
    return np.array(out)
if __name__=="__main__":
    res={}
    for Pr in (0.7,7.0,50.0):
        for bc in ('T','H'):
            r=run(Pr,Xend=max(2.0,4*Pr*0.3),bc=bc); res[f"{Pr}{bc}"]=r
            print(f"Pr={Pr} bc={bc} steps={len(r)}  final Nux={r[-1,3]:.4f} Num={r[-1,2]:.4f}  fappRe_Dh(end)={(-0) if False else (r[-1,4]*2/ (4*r[-1,0]/4) ):.3f}")
    r=run(1e3,Xend=4*1e3*0.3,bc='T',developed=True,growth=1.006); res["GraetzT"]=r
    r2=run(1e3,Xend=4*1e3*0.3,bc='H',developed=True,growth=1.006); res["GraetzH"]=r2
    np.savez("bl.npz",**res)
    # hydrodynamic check: dp = f_app * (4 x/Dh) * rho U^2/2 -> f_app Re_Dh = dp' *2 *Dh Re_Dh/(4x) ; x = X b Re_b, Dh=2b, Re_Dh=2Re_b -> = dp'*2*2b*2Re_b/(4 X b Re_b) = 2 dp'/X
    r=res["0.7T"]
    for xp in (0.001,0.005,0.01,0.02,0.05,0.2):
        # x+ = x/(Dh Re_Dh) = X/4
        i=np.searchsorted(r[:,0],4*xp); print(f"x+={xp}: f_app Re_Dh = {2*r[i,4]/r[i,0]:.2f}   (Shah-London flat duct: 0.001:111, 0.005:51.8?, 0.01:38.0?, 0.02:~30.6, 0.05:~26.4, fd 24 + 0.674/(4x+))  K-form: {24+0.674/(4*xp):.2f}")
    def at(r,xs,col): 
        i=np.searchsorted(r[:,1],xs); f=(xs-r[i-1,1])/(r[i,1]-r[i-1,1]); return r[i-1,col]+f*(r[i,col]-r[i-1,col])
    print("x*      GraetzT:Num,Nux   GraetzH:Nux | Pr0.7 T:Num,Nux H:Nux | Pr7 T:Num,Nux H:Nux | Pr50 T:Num,Nux H:Nux")
    for xs in (0.0005,0.001,0.002,0.005,0.01,0.02,0.05,0.1,0.25):
        row=[f"{xs:<7}", f"{at(res['GraetzT'],xs,2):.3f},{at(res['GraetzT'],xs,3):.3f}", f"{at(res['GraetzH'],xs,3):.3f} |"]
        for Pr in (0.7,7.0,50.0):
            row+= [f"{at(res[f'{Pr}T'],xs,2):.3f},{at(res[f'{Pr}T'],xs,3):.3f}", f"{at(res[f'{Pr}H'],xs,3):.3f} |"]
        print("  ".join(row))
