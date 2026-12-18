import {arcade,range,rand,clamp,wait,pick,ink,cream,gold,mint,rose,blue,lilac} from './playfield.js';
export function higher(n,v,b){return n>b.n||n===b.n&&v>b.v;}
const dice=()=>range(5).map(()=>rand(6)+1);
const matchCount=(hand,v,wild)=>hand.filter(k=>k===v||(wild&&v!==1&&k===1)).length;
function deal(s){
  Object.assign(s,{mine:dice(),cpu:dice(),bid:{n:0,v:0},n:2,v:3,reveal:false,wait:0,history:[],quip:'摇好了，敢先叫吗？',mood:'normal'});
  if(s.lead){s.quip='这轮我先来叫！';wait(s);}
}
function start(){const s={score:0,loss:0,lead:false,wild:false};deal(s);return s;}
function bid(s,n,v,cpu,f){
  s.bid={n,v};s.history.push({n,v,cpu});s.v=v%6+1;s.n=n+(v===6?1:0);
  if(cpu){
    s.quip=pick(['我叫 '+n+' 个 '+v+'，信不信？','手气正旺，'+n+' 个 '+v+'！','稳稳的，'+n+' 个 '+v+' 点']);
    s.mood='think';
  }else{
    s.quip='嗯…让我掂量掂量';
    s.mood='think';
  }
  f.sound('chip');if(!cpu)wait(s);
}
function call(s,byCPU,f){
  const {n,v}=s.bid;
  s.total=matchCount([...s.mine,...s.cpu],v,s.wild);
  const won=byCPU===(s.total>=n);
  s.reveal=true;s.lead=won;s.score+=+won;s.loss+=+!won;
  s.mood=won?'shock':'happy';
  s.quip=won?(byCPU?'啊！真被你唬住了…':'被你看穿了！'):(byCPU?'哈哈，早就觉得你在吹牛！':'我就说肯定够数嘛！');
  f.sound('rattle');f.motion('shake',.55);f.shake(won?5:7,.26);
  f.ring(170,162,won?mint:rose,82,.42);
  f.banner(won?'开盅获胜!':'对方拿下本轮',won?mint:rose,.9,150);
  f.burst(170,186,won?mint:rose,won?'你赢了这一轮':'对方得分',14);
  if(s.score===3||s.loss===3)f.end(s.score===3,'实际有 '+s.total+' 个 '+v+' 点'+(s.wild&&v!==1?'（含万能1）':'')+'，比分 '+s.score+' 比 '+s.loss,s.score*40+(s.score===3?80:0));
}
export function die(p,x,y,k,r=36,c=cream){
  const d=r*.23;
  p.box(x-r/2,y-r/2+3.5,r,r,'#08102275',r*.24);
  p.box(x-r/2,y-r/2,r,r,c,r*.24,'#0d183226');
  p.line(x-r*.32,y-r/2+2,x+r*.32,y-r/2+2,'#ffffff66',1.3);
  if(!k){p.txt('?',x,y,18,cream);return;}
  const mark=(a,b)=>p.dot(x+a*d,y+b*d,r*.09,k===1||k===4?'#d8434a':ink);
  if(k%2)mark(0,0);
  if(k>=2){mark(-1,-1);mark(1,1);}
  if(k>=4){mark(1,-1);mark(-1,1);}
  if(k===6){mark(1,0);mark(-1,0);}
}
export default arcade({id:'liars',name:'吹牛骰子',art:'🎭',accent:'#4c89f2',light:'#ffefc4',note:'斋/飞双模式，猜点博弈',
  how:'双方各五颗骰子，猜全桌至少有几个同点。数量相同须往大叫，开局前可切换「斋局」或「飞局（1点万能）」，先赢三轮获胜。'},{
  start,act(s,k,f){
    if(s.wait)return;
    if(k==='wild'&&!s.history.length&&!s.reveal){
      s.wild=!s.wild;s.quip=s.wild?'飞局开启：1 点可当万能点！':'斋局开启：点数各算各的';
      f.sound('select');return;
    }
    if(k==='next'){deal(s);f.sound('rattle');f.motion('shake',.47);return;}
    if(k==='cpu'){
      const b=s.bid,n=matchCount(s.cpu,b.v,s.wild);
      const opts=[];
      for(let v=1;v<=6;v++){
        const a=matchCount(s.cpu,v,s.wild);
        const min=Math.max(1,b.n+(v<=b.v?1:0));
        const exp=s.wild&&v!==1?1.65:0.85;
        if(min<=10)opts.push({v,n:Math.max(min,a),risk:min-a-exp+Math.random()*1.1});
      }
      opts.sort((a,b)=>a.risk-b.risk);
      const thr=s.wild&&b.v!==1?3.4:2.5;
      if(!opts.length||b.n&&(b.n-n>=thr+1||b.n-n>=thr&&Math.random()<.65||opts[0].risk>2.2))call(s,true,f);
      else bid(s,opts[0].n,opts[0].v,true,f);return;
    }
    if(k==='open')call(s,false,f);
    else if(k==='bid')bid(s,s.n,s.v,false,f);
    else {if(k==='plus'||k==='minus')s.n=clamp(s.n+(k==='plus'?1:-1),1,10);else s.v=+k;f.sound('select');}
  },
  draw(s,p,t){
    const {dot,box,face,txt,btn,hit,glow}=p;
    p.sky('#382c5c','#131731',t);
    // Warm velvet tavern table
    dot(170,168,158,'#9d734f',114);dot(170,168,152,'#145253',109);
    dot(170,168,136,'#1f7871',95);glow(170,160,110,'#73eed2',.09);
    // Header: opponent + scoreboard + mode toggle
    face(36,30,4,17,s.mood||'normal',!!s.wait);
    txt('阿栗 '+s.loss+'/3',94,22,14,cream);txt('你 '+s.score+'/3',94,40,14,gold);
    if(!s.history.length&&!s.reveal&&!s.wait){
      btn('wild',s.wild?'飞·1万能':'斋·无万能',228,15,100,s.wild?lilac:ink,30);
    }else{
      box(232,16,96,26,'#111c36cc',12,'#ffffff26');
      txt(s.wild?'飞·1万能':'斋·无万能',280,29,12,s.wild?lilac:blue);
    }
    // Opponent speech bubble
    if(s.quip){
      box(134,48,194,22,'#0d1734d4',11,'#ffffff24');
      txt(s.quip,231,59,11.5,cream,184);
    }
    // Opponent dice (with animated cup lift on reveal!)
    const lift=s.reveal?Math.min(1,1-p.motion('shake')):0;
    s.cpu.forEach((v,i)=>{
      const match=s.reveal&&(v===s.bid.v||(s.wild&&s.bid.v!==1&&v===1));
      const col=!s.reveal?'#273859':v===s.bid.v?gold:match?lilac:cream;
      p.at(68+i*51,98-10*p.motion('shake')*Math.abs(Math.sin(t*26+i)),p.motion('shake')*Math.sin(t*24+i)*.4,()=>die(p,0,0,s.reveal?v:0,38,col));
    });
    if(!s.reveal||lift<.95){
      const cupY=98-lift*68;
      p.g.save();p.g.globalAlpha=s.reveal?Math.max(0,1-lift):1;
      if(!s.reveal){/* subtle cup shadow cap over hidden dice */}
      else{box(44,cupY-24,252,44,'#3c2438e0',16,gold);txt('开盅!',170,cupY-2,16,gold);}
      p.g.restore();
    }
    // Player dice
    s.mine.forEach((v,i)=>{
      const match=s.bid.v&&(v===s.bid.v||(s.wild&&s.bid.v!==1&&v===1));
      const col=v===s.bid.v?gold:match?lilac:cream;
      p.at(68+i*51,234-10*p.motion('shake')*Math.abs(Math.sin(t*26+i)),p.motion('shake')*Math.sin(t*24+i)*.35,()=>die(p,0,0,v,39,col));
    });
    // Center current bid + recent history ribbon
    const b=s.history.at(-1);
    if(b){
      box(56,136,228,54,'#0d1834e6',22,gold);
      txt((b.cpu?'阿栗':'你')+' 叫了 '+b.n+' 个',142,163,16.5,cream);
      die(p,242,163,b.v,32,gold);
      if(s.history.length>1){
        const recent=s.history.slice(-4,-1).map(h=>(h.cpu?'栗':'你')+h.n+'×'+h.v).join(' › ');
        txt(recent,170,202,11,'#d4f0e8aa',280);
      }
    }else txt('摇好了，先叫个点数吧',170,165,16,cream);
    if(s.reveal){
      txt('开盅 · 共 '+s.total+' 个 '+s.bid.v+' 点'+(s.wild&&s.bid.v!==1?'（含1万能）':''),170,318,17.5,gold);
      btn('next','下一轮',55,386,230,mint,46);return;
    }
    if(s.wait){txt('阿栗在掂量'+'.'.repeat(Math.floor(t*4)%4),170,342,17,cream);return;}
    for(let i=1;i<7;i++){const x=32+(i-1)*55;die(p,x,305,i,42,s.v===i?gold:cream);hit(String(i),x-25,280,50,50,i+' 点');}
    btn('minus','−',38,342,64,ink,38);btn('plus','+',238,342,64,ink,38);
    txt(s.n+' 个 '+s.v+' 点',170,361,18,gold);
    if(b)btn('open','开盅!',12,402,102,rose,42);
    if(higher(s.n,s.v,s.bid)&&s.n<=10)btn('bid','叫点',b?124:12,402,b?204:316,mint,42);
    else txt('请加大数量或点数',224,423,13.5,rose);
  }
});
