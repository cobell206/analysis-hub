import numpy as np
from scipy.optimize import minimize_scalar, minimize
from blmarch import run
Prs=[0.7,1.5,3,7,15,50,150]
xs=np.geomspace(3e-4,0.3,40)
def fT(Pr): return 0.564/(1+(1.664*Pr**(1/6))**4.5)**(2/9)
def fH(Pr): return 0.886/(1+(1.909*Pr**(1/6))**4.5)**(2/9)
def model(x,Pr,bc,n,m):
    C,Nufd,f=(0.6410,7.541,fT(Pr)) if bc=='T' else (0.7755,8.235,fH(Pr))
    lev=C*(24/x)**(1/3)
    g=(lev**n+Nufd**n)**(1/n)
    if m is None: return g
    return ((2*f/np.sqrt(x))**m+g**m)**(1/m)
data={}
for bc in 'TH':
    r=run(1e3,Xend=4*1e3*0.32,bc=bc,developed=True)
    x=r[:,1]; 
    if bc=='T': y=r[:,2]
    else: # integral mean of local Nu_x,H
        y=np.concatenate([[r[0,3]*1.5], (np.cumsum(0.5*(r[1:,3]+r[:-1,3])*np.diff(x))+r[0,3]*1.5*x[0])/x[1:]])
    data[('G',bc)]=np.interp(xs,x,y)
    best=minimize_scalar(lambda n: np.max(np.abs(np.log(model(xs,1e3,bc,n,None)/data[('G',bc)]))),bounds=(2,8),method='bounded')
    print(f"Graetz {bc}: best n={best.x:.2f} maxerr={100*(np.exp(best.fun)-1):.2f}% ; n=3.5 -> {100*np.max(np.abs(model(xs,1e3,bc,3.5,None)/data[('G',bc)]-1)):.2f}%  ; n=5 -> {100*np.max(np.abs(model(xs,1e3,bc,5,None)/data[('G',bc)]-1)):.2f}%")
ms={}
for Pr in Prs:
    for bc in 'TH':
        r=run(Pr,Xend=4*Pr*0.32,bc=bc); x=r[:,1]
        if bc=='T': y=r[:,2]
        else: y=np.concatenate([[r[0,3]*2], (np.cumsum(0.5*(r[1:,3]+r[:-1,3])*np.diff(x))+r[0,3]*2*x[0])/x[1:]])
        data[(Pr,bc)]=np.interp(xs,x,y)
        best=minimize_scalar(lambda m: np.max(np.abs(np.log(model(xs,Pr,bc,3.5,m)/data[(Pr,bc)]))),bounds=(1,12),method='bounded')
        ms[(Pr,bc)]=best.x
        mMY=2.27+1.65*Pr**(1/3)
        print(f"Pr={Pr} {bc}: best m={best.x:.2f} maxerr={100*(np.exp(best.fun)-1):.2f}% | MY m={mMY:.2f}: maxerr={100*np.max(np.abs(model(xs,Pr,bc,3.5,mMY)/data[(Pr,bc)]-1)):.2f}%")
np.save("nudata.npy",{str(k):v for k,v in data.items()},allow_pickle=True)
# global fit m = a + b*Pr^c for both bc
def obj(p):
    e=0
    for Pr in Prs:
        for bc in 'TH':
            m=p[0]+p[1]*Pr**p[2]
            e=max(e,np.max(np.abs(np.log(model(xs,Pr,bc,3.5,m)/data[(Pr,bc)]))))
    return e
best=minimize(obj,[2.0,1.0,0.33],method='Nelder-Mead',options=dict(xatol=1e-3,fatol=1e-5,maxiter=2000))
print("global m(Pr)=a+b*Pr^c:",best.x,"maxerr %.2f%%"%(100*(np.exp(best.fun)-1)))
for a,b,c in ((2.27,1.65,1/3),(2.0,1.0,1/3),(1.5,1.5,1/3),(2,1.5,0.4)):
    print((a,b,c),"maxerr %.2f%%"%(100*(np.exp(obj([a,b,c]))-1)))
p=best.x
print("x*      "+"  ".join(f"Pr={Pr}{bc}" for Pr in (0.7,7,50) for bc in 'TH'))
for i in range(0,40,4):
    print(f"{xs[i]:.5f} "+"  ".join(f"{data[(Pr,bc)][i]:.2f}/{model(xs[i],Pr,bc,3.5,p[0]+p[1]*Pr**p[2]):.2f}" for Pr in (0.7,7,50) for bc in 'TH'))
