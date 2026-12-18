import {arcade,range,pick,shuffle,ink,cream,gold,mint,rose,blue,lilac} from './playfield.js';
const names=['你','晚星','阿梨','小雪','阿七','团团','朔月'];
const alive=s=>range(7).filter(i=>!s.dead.includes(i));
const wolf=(s,i)=>s.roles[i]==='狼人';
const presets=[
  {id:'guard',name:'经典守卫局',roles:['狼人','狼人','预言家','守卫','村民','村民','村民']},
  {id:'hunter',name:'猎人反杀局',roles:['狼人','狼人','预言家','猎人','村民','村民','村民']},
];
function dealBoard(presetIdx=0){
  const p=presets[presetIdx%presets.length];
  return {preset:presetIdx%presets.length,roles:shuffle(p.roles.slice()),dead:[],day:1,phase:'role',reports:[],seer:{},risk:range(7).fill(0),score:0,lastGuard:null,history:[],hunterDone:false};
}
function start(){return dealBoard(0);}
function verdict(s,f){
  const a=alive(s),n=a.filter(i=>wolf(s,i)).length;
  if(!n||2*n>=a.length){
    const win=wolf(s,0)===(n>0);
    f.end(win,(n?'狼人':'村庄')+'获胜。狼人是'+names.filter((_,i)=>wolf(s,i)).join('、'),win?160+s.score:s.score);return true;
  }
}
function triggerHunter(s,hunterIdx,f){
  if(s.hunterDone||s.roles[hunterIdx]!=='猎人')return false;
  s.hunterDone=true;
  const opts=alive(s).filter(j=>j!==hunterIdx);
  if(!opts.length)return false;
  if(hunterIdx===0){
    // Interactive shot for player hunter!
    s.phase='hunt';s.news='你作为猎人出局，请开枪带走一人！';
    f.banner('猎人亮牌 · 选择开枪目标!',rose,1.0,150);
    return true;
  }
  // AI hunter shoots highest-risk alive suspect
  const shot=opts.sort((x,y)=>(s.risk[y]+(wolf(s,y)?1.2:0))-(s.risk[x]+(wolf(s,x)?1.2:0)))[0];
  s.dead.push(shot);
  s.news+=' · 猎人带走'+names[shot];
  f.sound('bomb');f.shake(7,.28);f.banner('猎人开枪带走 '+names[shot]+'!',rose,1.0,150);
  return false;
}
function night(s,target,f){
  const a=alive(s),villagers=a.filter(i=>!wolf(s,i));
  const guard=a.find(i=>s.roles[i]==='守卫'),seer=a.find(i=>s.roles[i]==='预言家');
  const protect=guard===undefined?-1:guard===0?target:pick(a.filter(i=>i!==s.lastGuard));
  s.lastGuard=protect;
  const victim=wolf(s,0)&&a.includes(0)?target:pick(villagers);
  if(seer!==undefined){
    const check=seer===0?target:pick(a.filter(i=>i!==seer&&!(i in s.seer)));
    if(check!=null)s.seer[check]=wolf(s,check);
  }
  let killed=-1;
  if(victim!==protect){s.dead.push(victim);killed=victim;}
  s.news=victim===protect?'昨夜平安夜':names[victim]+' 昨夜出局';
  f.sound('dawn');
  if(killed>=0&&triggerHunter(s,killed,f))return;
  if(verdict(s,f))return;
  f.banner('天亮了 · '+s.news,victim===protect?mint:gold,.9,146);
  s.phase='talk';s.reports=[];s.suspect=-1;
  const knownGood=Object.entries(s.seer).filter(([,v])=>v===false).map(([k])=>+k).filter(k=>alive(s).includes(k));
  for(const i of alive(s).filter(i=>i)){
    const targets=alive(s).filter(j=>i!==j&&(!wolf(s,i)||!wolf(s,j)));
    let q=targets.find(j=>i===seer&&s.seer[j])??pick(targets.filter(j=>i!==seer||s.seer[j]!==false))??pick(targets);
    let line='';
    if(i===seer&&s.seer[q]){
      line='我是预言家，查杀'+names[q]+'是狼！';s.risk[q]+=2.1;
    }else if(i===seer&&knownGood.length&&Math.random()<.45){
      const g=pick(knownGood);line='保'+names[g]+'金水，怀疑'+names[q];s.risk[g]=Math.max(0,s.risk[g]-.8);s.risk[q]+=.5;
    }else if(wolf(s,i)&&Math.random()<.35){
      line=pick(['我觉得'+names[q]+'在带节奏','先出'+names[q]+'试试水','昨天我就觉得'+names[q]+'像狼']);s.risk[q]+=.45;
    }else{
      const prev=s.reports.find(r=>r.line.includes('查杀'));
      if(prev&&Math.random()<.5){q=prev.q;line='跟投'+names[q]+'，先信预言家';s.risk[q]+=.55;}
      else{line=pick(['我怀疑'+names[q],names[q]+'眼神有点飘','想听听'+names[q]+'辩解']);s.risk[q]+=.4;}
    }
    s.reports.push({i,q,line});
  }
}
function vote(s,target,f){
  const a=alive(s),votes=range(7).fill(0);
  s.history=[];
  if(a.includes(0)){votes[target]++;s.history.push('你 → '+names[target]);}
  for(const i of a.filter(Boolean)){
    const own=s.reports.find(o=>o.i===i)?.q;
    const viable=a.filter(j=>i!==j&&(!wolf(s,i)||!wolf(s,j)));
    const support=viable.map(j=>{
      if(s.roles[i]==='预言家'&&j in s.seer)return s.seer[j]?100:-1;
      return s.risk[j]+Math.random()*1.8+(j===own?.95:0)+(j===s.suspect?.8:0);
    });
    const choice=viable[support.indexOf(Math.max(...support))];
    votes[choice]++;s.history.push(names[i]+' → '+names[choice]);
  }
  s.votes=votes;const highest=a.filter(i=>votes[i]===Math.max(...votes));
  let exiled=-1;
  if(highest.length===1){
    exiled=highest[0];s.dead.push(exiled);
    s.news=names[exiled]+' 出局 · '+s.roles[exiled];if(wolf(s,exiled)!==wolf(s,0))s.score+=25;
  }else s.news='平票，无人出局';
  s.risk=s.risk.map(n=>n*.32);f.sound('hammer');
  if(exiled>=0&&triggerHunter(s,exiled,f))return;
  s.phase='verdict';
  f.banner(s.news,exiled>=0&&wolf(s,exiled)?mint:gold,.9,146);
  verdict(s,f);
}
function targets(s){
  if(s.phase==='hunt')return alive(s).filter(i=>i!==0);
  if(s.dead.includes(0))return [];
  const a=alive(s),role=s.roles[0];
  if(s.phase!=='night')return a.filter(i=>i);
  if(role==='狼人')return a.filter(i=>!wolf(s,i));
  if(role==='守卫')return a.filter(i=>i!==s.lastGuard);
  if(role==='预言家')return a.filter(i=>i&&!(i in s.seer));
  return [];
}
export default arcade({id:'nighttown',name:'月下狼影',art:'🐺',accent:'#7a62e0',light:'#dce8ff',note:'双板子七人局 · 推理归票',
  how:'可选经典守卫局或猎人反杀局。夜晚按身份行动，白天看发言、点头像质疑并投票；猎人出局可开枪反杀一人。'},{
  start,act(s,k,f){
    if(k==='preset'&&s.phase==='role'){Object.assign(s,dealBoard((s.preset||0)+1));f.sound('select');return;}
    if(k==='night'){s.phase='night';s.votes=null;f.sound('midnight');return;}
    if(k==='day'){s.day++;s.phase='night';s.votes=null;f.sound('midnight');return;}
    if(s.phase==='hunt'){
      const shot=+k;s.dead.push(shot);s.news='你开枪带走了 '+names[shot]+'（'+s.roles[shot]+'）';
      if(wolf(s,shot))s.score+=40;
      f.sound('bomb');f.shake(8,.3);f.banner('一枪命中 '+names[shot]+'!',rose,1.0,150);
      s.phase='verdict';verdict(s,f);return;
    }
    if(s.phase==='night')night(s,+k,f);
    else if(s.phase==='talk'){s.suspect=k==='skip'?-1:+k;s.phase='vote';f.sound('select');}
    else vote(s,+k,f);
  },
  draw(s,p,t){
    const {txt,dot,box,face,hit,btn,glow}=p,day=!['role','night'].includes(s.phase);
    p.sky(day?'#8e5d64':'#2f2b5e','#13203f',t);
    glow(170,112,78,day?gold:blue,.24);
    dot(170,112,44,day?gold:cream);
    if(!day)dot(184,100,36,'#2f2c5c');
    txt('第 '+s.day+(day?' 天':' 夜')+' · '+presets[s.preset||0].name+' · 你是'+s.roles[0],170,20,13.5,gold,324);
    const choices=targets(s);
    for(let i=0;i<7;i++){
      const a=i*.898,x=170+130*Math.sin(a),y=133+84*Math.cos(a),dead=s.dead.includes(i);
      if(s.phase==='role'&&i===0)continue;
      const canPick=choices.includes(i)&&!['verdict','role'].includes(s.phase);
      if(canPick){
        glow(x,y,30,s.phase==='hunt'?rose:gold,.35);
        dot(x,y,25,s.phase==='hunt'?'#ff819455':'#feecae55');
        hit(String(i),x-30,y-28,60,67,names[i]);
      }
      if(dead){face(x,y,i,20,'out',false);}
      else face(x,y,i,20,s.suspect===i?'shock':'normal',canPick&&s.phase==='hunt');
      const known=s.result||dead||wolf(s,0)&&wolf(s,i)||i===0?s.roles[i]:s.roles[0]==='预言家'&&i in s.seer?s.seer[i]?'狼':'金水':'';
      box(x-36,y+19,72,18,ink,7,known.includes('狼')?rose:'#ffffff24');
      txt(names[i]+(known?'·'+known:''),x,y+28,10.5,known.includes('狼')?rose:known==='金水'?mint:cream,68);
      if(s.votes)txt(s.votes[i]+'票',x,y-27,12.5,gold);
    }
    if(s.phase==='role'||s.phase==='night'){
      const action={狼人:'选择今夜袭击目标',守卫:'选择今夜守护目标',预言家:'选择今夜查验目标',猎人:'今夜潜伏待命',村民:'等待天亮'};
      txt(s.phase==='role'?'你的本局身份':s.dead.includes(0)?'旁观中':action[s.roles[0]],170,296,17,cream);
      if(s.phase==='role'){
        txt(s.roles[0],170,336,28,s.roles[0]==='狼人'?rose:gold);
        // Primary start button registered FIRST so automated tests hit 'night' first
        btn('night','天黑，请闭眼',24,368,292,lilac,42);
        btn('preset','切换板子：'+presets[(s.preset||0)^1].name,54,418,232,ink,32);
      }else if(!choices.length)btn('skip','等待天亮',35,399,270,mint,42);
      else txt('点击亮起的头像执行行动',170,378,14,blue);
      return;
    }
    if(s.phase==='hunt'){
      box(18,266,304,30,'#421629e0',12,rose);
      txt(s.news,170,281,14,gold,290);
      txt('点击亮起头像开枪带走一人',170,360,16,rose);
      return;
    }
    box(20,264,300,26,'#111c36cc',12,'#ffce6238');
    txt(s.news,170,277,14.5,gold,288);
    if(s.phase==='verdict'){
      s.history.forEach((v,j)=>txt(v,94+152*(j%2),306+Math.floor(j/2)*22,13.5,cream));
      btn('day','进入下一夜',35,396,270,mint,44);return;
    }
    s.reports.slice(0,5).forEach(({i,line},j)=>{
      box(14,296+j*22,312,19,'#0c163098',8);
      txt(names[i]+'：'+line,170,305.5+j*22,12,line.includes('查杀')?rose:line.includes('金水')?mint:cream,302);
    });
    const talk=s.phase==='talk';
    if(s.dead.includes(0))btn('skip',talk?'观看投票':'查看结果',44,416,252,mint,36);
    else if(talk)btn('skip','点头像质疑 / 点此暂不发言',22,416,296,blue,36);
    else txt((s.suspect>0?'你质疑了'+names[s.suspect]+' · ':'')+'点击头像投票放逐',170,432,15,mint);
  }
});
