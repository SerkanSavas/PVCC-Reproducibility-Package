from pathlib import Path
import csv
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
plt.rcParams["pdf.fonttype"] = 42
root=Path(__file__).resolve().parents[1]
rows=list(csv.DictReader((root/"results/simulation_summary.csv").open()))
scs=["no_churn","low_churn","high_churn","contention_faults"]
labels=["No churn","Low churn","High churn","Contention\n+ outages"]
modes=["global_epoch","global_revalidate","pvcc"]
names=["Global epoch","Global revalidation","PVCC"]
colors=["#949FA8","#567689","#147D82"]
def get(sc,m,k): return float(next(r[k] for r in rows if r["scenario"]==sc and r["mode"]==m))
plt.rcParams.update({"font.size":10,"axes.spines.top":False,"axes.spines.right":False})
fig,ax=plt.subplots(1,2,figsize=(10,4.2),layout="constrained")
x=np.arange(4)
for j,m in enumerate(modes):
 y=[100*get(s,m,"commit_fraction_mean") for s in scs]
 e=[100*get(s,m,"commit_fraction_sd") for s in scs]
 ax[0].bar(x+(j-1)*.23,y,.22,label=names[j],color=colors[j],yerr=e,error_kw={"capsize":2,"lw":.6})
 y=[get(s,m,"mean_update_wait_ticks_mean") for s in scs]
 e=[get(s,m,"mean_update_wait_ticks_sd") for s in scs]
 ax[1].bar(x+(j-1)*.23,y,.22,color=colors[j],yerr=e,error_kw={"capsize":2,"lw":.6})
ax[0].set_ylabel("Committed proposals (%)");ax[0].set_ylim(0,108)
ax[1].set_ylabel("Mean policy-update wait (ticks)");ax[1].set_ylim(bottom=0)
for a in ax: a.set_xticks(x,labels);a.grid(axis="y",alpha=.2);a.set_axisbelow(True)
ax[0].legend(frameon=False,fontsize=9)
fig.savefig(root/"figures/results.pdf",dpi=240)
plt.close(fig)
fig,ax=plt.subplots(figsize=(8,4.3),layout="constrained")
modes=["global_revalidate","global_selective","scoped_full","pvcc"]; names=["Global / full","Global / selective","Scoped / full","Scoped / selective (PVCC)"]
colors=["#8D9BA5","#C3A55D","#557E9A","#147D82"]
for j,m in enumerate(modes):
 ax.bar(x+(j-1.5)*.19,[get(s,m,"version_checks_per_proposal_mean") for s in scs],.18,label=names[j],color=colors[j])
ax.set_xticks(x,labels);ax.set_ylabel("Policy-version inspections / proposal");ax.set_ylim(0,29);ax.legend(ncol=2,frameon=False,fontsize=9,loc="upper center");ax.grid(axis="y",alpha=.2);ax.set_axisbelow(True)
fig.savefig(root/"figures/ablation.pdf",dpi=240)
