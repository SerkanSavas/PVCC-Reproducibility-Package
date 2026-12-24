import csv, statistics as st, pathlib
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
plt.rcParams["pdf.fonttype"] = 42
import numpy as np
root=pathlib.Path(__file__).resolve().parents[1]
raw=list(csv.DictReader((root/'results/fabric/benchmark/full/verified_rounds.csv').open()))
scenarios=['stable','low_churn','high_churn','hot_contention']
methods=['global_full','global_selective','scoped_full','pvcc']
labels=['Global full','Global selective','Scoped full','PVCC']
colors=['#61788A','#A2B0BB','#447BBA','#168477']
plt.rcParams.update({'font.family':'DejaVu Sans','font.size':10,'axes.spines.top':False,'axes.spines.right':False})
fig,axs=plt.subplots(1,2,figsize=(11,4.1),layout='constrained')
for ax,metric,scale,ylabel in [(axs[0],'goodputPerSec',1,'Goodput (unique effects/s)'),(axs[1],'committedFraction',100,'Committed (% of offered)')]:
    for i,m in enumerate(methods):
        for j,s in enumerate(scenarios):
            y=[float(r[metric])*scale for r in raw if r['method']==m and r['scenario']==s]
            x=j+(i-1.5)*.19
            ax.bar(x,st.mean(y),width=.18,color=colors[i],label=labels[i] if j==0 else None,alpha=.86)
            ax.errorbar(x,st.mean(y),yerr=st.stdev(y),fmt='none',ecolor='#273746',elinewidth=.8,capsize=2)
            ax.scatter([x+(k-2)*.023 for k in range(5)],y,s=9,c='#202A32',alpha=.74,zorder=3)
    ax.set_xticks(range(4),['Stable','Low\nchurn','High\nchurn','Hot\ncontention'])
    ax.set_ylabel(ylabel);ax.set_ylim(bottom=0);ax.grid(axis='y',alpha=.2);ax.set_axisbelow(True)
axs[0].set_title('(a) Goodput');axs[1].set_title('(b) Completion fraction')
fig.legend(*axs[0].get_legend_handles_labels(),loc='outside lower center',ncol=4,frameon=False)
fig.savefig(root/'figures/fabric_goodput.pdf',dpi=300,bbox_inches='tight');plt.close(fig)
fig,axs=plt.subplots(1,2,figsize=(11,4.2),layout='constrained')
for ax,metric,scale,ylabel in [(axs[0],'meanLatencyMs',.001,'Committed proposal latency (s)'),(axs[1],'invalid',1,'MVCC-invalid submissions per round')]:
    for i,m in enumerate(methods):
        for j,s in enumerate(scenarios):
            y=[float(r[metric])*scale for r in raw if r['method']==m and r['scenario']==s and r[metric]]
            x=j+(i-1.5)*.19
            ax.bar(x,st.mean(y),width=.18,color=colors[i],label=labels[i] if j==0 else None,alpha=.86)
            ax.errorbar(x,st.mean(y),yerr=st.stdev(y),fmt='none',ecolor='#273746',elinewidth=.8,capsize=2)
            ax.scatter([x+(k-(len(y)-1)/2)*.021 for k in range(len(y))],y,s=9,c='#202A32',alpha=.74,zorder=3)
    ax.set_xticks(range(4),['Stable','Low\nchurn','High\nchurn','Hot\ncontention'])
    ax.set_ylabel(ylabel);ax.set_ylim(bottom=0);ax.grid(axis='y',alpha=.2);ax.set_axisbelow(True)
axs[0].set_title('(a) End-to-end latency (commits only)');axs[1].set_title('(b) Local MVCC conflict burden')
fig.legend(*axs[0].get_legend_handles_labels(),loc='outside lower center',ncol=4,frameon=False)
fig.savefig(root/'figures/fabric_latency_mvcc.pdf',dpi=300,bbox_inches='tight')
