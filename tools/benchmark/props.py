import numpy as np, CoolProp.CoolProp as CP
from scipy.optimize import curve_fit
np.set_printoptions(precision=6, suppress=False)
P=101325.0
def table(fl, Ts, P=P):
    out=[]
    for T in Ts:
        TK=T+273.15
        out.append([CP.PropsSI(k,'T',TK,'P',P,fl) for k in ('D','C','L','V')])
    return np.array(out)
def polyfit_report(name, T, y, deg):
    c=np.polyfit(T,y,deg)[::-1]
    err=np.max(np.abs(np.polyval(c[::-1],T)/y-1))*100
    print(f"  {name}: coeffs a0..a{deg} = "+", ".join(f"{v:.6e}" for v in c)+f"   maxerr {err:.3f}%")
    return c
def vogel(TK,a,b,c): return a+b/(TK-c)
def vogel_report(T,mu,p0=(-10,500,150)):
    p,_=curve_fit(vogel,T+273.15,np.log(mu),p0=p0,maxfev=20000)
    err=np.max(np.abs(np.exp(vogel(T+273.15,*p))/mu-1))*100
    print(f"  mu = exp(A + B/(T_K - C)): A={p[0]:.5f}, B={p[1]:.3f}, C={p[2]:.3f}   maxerr {err:.3f}%")
# AIR
T=np.linspace(-20,200,111); a=table('Air',T)
print("AIR  (-20..200 C, 1 atm)")
TK=T+273.15
rho_ig=P/(287.05*TK); print("  rho ideal gas maxerr %.3f%%"%(np.max(np.abs(rho_ig/a[:,0]-1))*100))
polyfit_report("cp",T,a[:,1],2)
mu_s=1.716e-5*(TK/273.15)**1.5*(273.15+110.4)/(TK+110.4); print("  mu Sutherland maxerr %.3f%%"%(np.max(np.abs(mu_s/a[:,3]-1))*100))
k_s=0.02414*(TK/273.15)**1.5*(273.15+194)/(TK+194); print("  k Sutherland maxerr %.3f%%"%(np.max(np.abs(k_s/a[:,2]-1))*100))
polyfit_report("k",T,a[:,2],2); polyfit_report("mu",T,a[:,3],2)
for t in (0,20,25,50,100): 
    r=table('Air',[t])[0]; print("  T=%g: rho=%.4f cp=%.1f k=%.5f mu=%.4e Pr=%.4f"%(t,*r,r[1]*r[3]/r[2]))
# WATER
T=np.linspace(0.5,99.5,100); w=table('Water',T)
print("WATER (0..100 C, 1 atm)")
polyfit_report("rho",T,w[:,0],3); polyfit_report("rho",T,w[:,0],4); polyfit_report("cp",T,w[:,1],4); polyfit_report("k",T,w[:,2],2); polyfit_report("k",T,w[:,2],3)
vogel_report(T,w[:,3])
mu_v=2.414e-5*10**(247.8/(T+273.15-140)); print("  classic Vogel 2.414e-5*10^(247.8/(T-140)) maxerr %.3f%%"%(np.max(np.abs(mu_v/w[:,3]-1))*100))
for t in (5,20,25,40,60,80): 
    r=table('Water',[t])[0]; print("  T=%g: rho=%.2f cp=%.1f k=%.5f mu=%.4e Pr=%.3f"%(t,*r,r[1]*r[3]/r[2]))
# glycols / dielectric
for fl,lab,Tr in (('INCOMP::AEG-50%','EG-water 50% vol (ASHRAE AEG)',(-20,100)),('INCOMP::MEG-50%','EG-water 50% mass (MEG)',(-20,100)),('INCOMP::APG-50%','PG-water 50% vol',(-10,100))):
    try:
        T=np.linspace(Tr[0],Tr[1],121); g=table(fl,T)
        print(lab,Tr)
        polyfit_report("rho",T,g[:,0],2); polyfit_report("cp",T,g[:,1],2); polyfit_report("k",T,g[:,2],2); vogel_report(T,g[:,3])
        for t in (0,20,40,60,80): 
            r=table(fl,[t])[0]; print("  T=%g: rho=%.2f cp=%.1f k=%.5f mu=%.4e Pr=%.2f"%(t,*r,r[1]*r[3]/r[2]))
    except Exception as e: print(lab,"ERR",e)
print(CP.get_global_param_string("incompressible_list_pure"))
