// Teste (só lê): o 1X2 do modelo subestima empates e sobrestima vitórias fora? Ajuste walk-forward de 2 factores. Correr: node scripts/calibra1x2.js
const fs=require('fs');const files=fs.readdirSync('data').filter(f=>/^\d{4}-\d\d-\d\d\.json$/.test(f)).sort();
const G=[];for(const f of files){let d;try{d=JSON.parse(fs.readFileSync('data/'+f))}catch(e){continue}for(const m of d.matches||[]){if(m.finished&&m.prediction&&m.prediction.v===2&&m.preGame!==false){const o=m.prediction.groups.find(g=>g.key==='1x2').options;G.push({f,p:[o[0].prob,o[1].prob,o[2].prob],y:o[0].hit?0:o[1].hit?1:2});}}}
G.sort((a,b)=>a.f<b.f?-1:1);
const ll=(g,d,a)=>{const q=[g.p[0],g.p[1]*d,g.p[2]*a];const s=q[0]+q[1]+q[2];return Math.log(q[g.y]/s);};
const mean=(arr,fn)=>arr.reduce((s,x)=>s+fn(x),0)/arr.length;
function fit(rows){let best=[1,1,-1e9];for(let d=0.9;d<=1.5;d+=0.02)for(let a=0.7;a<=1.1;a+=0.02){const v=mean(rows,g=>ll(g,d,a));if(v>best[2])best=[d,a,v];}return best;}
console.log('n',G.length);
const all=fit(G);console.log('ajuste em tudo: empate x',all[0].toFixed(2),'fora x',all[1].toFixed(2),'ganho/jogo',(all[2]-mean(G,g=>ll(g,1,1))).toFixed(4));
// walk-forward: blocos por ordem de tempo
const K=5,sz=Math.floor(G.length/K);let diffs=[];
for(let k=1;k<K;k++){const tr=G.slice(0,k*sz),te=G.slice(k*sz,k===K-1?G.length:(k+1)*sz);const [d,a]=fit(tr);console.log('bloco',k,'treino',tr.length,'d',d.toFixed(2),'a',a.toFixed(2));for(const g of te)diffs.push(ll(g,d,a)-ll(g,1,1));}
const m=mean(diffs,x=>x),se=Math.sqrt(mean(diffs,x=>(x-m)**2)/(diffs.length-1));
console.log('walk-forward: ganho',m.toFixed(4),'±',se.toFixed(4),'em',diffs.length,'jogos');
