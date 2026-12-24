'use strict';
const {MODES}=require('../chaincode/core');
const SCENARIOS={
 stable:{requests:16,intervalMs:1500,updates:0,guards:1,hotspotPct:5,togglePct:0},
 low_churn:{requests:16,intervalMs:1500,updates:8,guards:1,hotspotPct:10,togglePct:25},
 high_churn:{requests:16,intervalMs:1500,updates:16,guards:1,hotspotPct:10,togglePct:45},
 hot_contention:{requests:16,intervalMs:750,updates:16,guards:2,hotspotPct:65,togglePct:40}
};
function rng(seed){
 let a=seed>>>0;return ()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296;};
}
function shuffle(x,r){const a=x.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(r()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;}
function trace(scenario,seed,pilot=false){
 const cfg={...SCENARIOS[scenario]};if(pilot){cfg.requests=4;cfg.updates=scenario==='stable'?0:3;cfg.intervalMs=1000;}
 const idx=Object.keys(SCENARIOS).indexOf(scenario),r=rng(seed*104729+idx*7919+12345);
 const policies={C:Array.from({length:12},(_,i)=>'p'+i),M:Array.from({length:12},(_,i)=>'p'+i)};
 const targets={C:Array.from({length:6},(_,i)=>'t'+i),M:Array.from({length:6},(_,i)=>'t'+i)};
 const rules={};
 for(const c of ['C','M'])for(const t of targets[c]){rules[c+':'+t]={C:shuffle(policies.C,r).slice(0,cfg.guards).sort(),M:shuffle(policies.M,r).slice(0,cfg.guards).sort()};}
 const requests=Array.from({length:cfg.requests},(_,i)=>{
  const hot=r()<cfg.hotspotPct/100,channel=hot?'C':(r()<0.5?'C':'M'),key=hot?'t0':targets[channel][Math.floor(r()*6)];
  return {id:'q'+i,arrivalMs:i*cfg.intervalMs,readyDelayMs:1000+Math.floor(r()*2000),target:{channel,key},newValue:i+1,duplicate:r()<0.25};
 });
 const updates=Array.from({length:cfg.updates},(_,i)=>({id:'u'+i,arrivalMs:Math.floor((i+0.5)*cfg.requests*cfg.intervalMs/cfg.updates)+Math.floor(r()*250),channel:r()<0.5?'C':'M',key:'p'+Math.floor(r()*12),toggle:r()<cfg.togglePct/100}));
 return {scenario,seed,cfg,policies,targets,rules,requests,updates};
}
function schedule(pilot){
 if(pilot)return MODES.map(mode=>({scenario:'low_churn',seed:0,mode}));
 const r=rng(871327),plan=[];
 for(let seed=0;seed<5;seed++)for(const scenario of shuffle(Object.keys(SCENARIOS),r))for(const mode of shuffle(MODES,r))plan.push({scenario,seed,mode});
 return plan;
}
module.exports={SCENARIOS,trace,schedule};
