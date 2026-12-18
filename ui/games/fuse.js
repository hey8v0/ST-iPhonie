import {arcade,range,rand,shuffle,wait,colors,ink,cream,gold,mint,rose,blue,lilac} from './playfield.js';
const kits=['探测','换位','跳过','洗牌','拆除'];
function start(){
  return {deck:shuffle([...range(11).fill(0),1,1,1,1,1]),hp:[3,3],kit:[[2,2,1,1,1],[2,2,1,1,1]],peek:[null,null],score:0,
    note:'红弹暗藏牌堆，善用工具拆招',used:false,lastEvt:''};
}
function drawCard(s,i,f){
  const bomb=s.deck.shift();f.motion('draw',.32);
  if(bomb){
    if(s.kit[i][4]){
      s.kit[i][4]--;s.note='自动拆除成功！';s.lastEvt='defuse';
      f.sound('zap');f.ring(170,162,mint,72,.38);f.banner((i?'电脑':'你')+' 自动拆除!',mint,.8,148);
    }else{
      s.hp[i]--;s.note='引爆！失去一颗心';s.lastEvt='boom'+i;
      f.sound('bomb');f.shake(9,.34);f.ring(170,162,rose,95,.42);f.banner((i?'电脑':'你')+' 踩雷 -1 ♥',rose,.9,148);
    }
  }else{
    const k=rand(4);s.kit[i][k]++;s.note='安全，补给「'+kits[k]+'」';s.lastEvt='safe';
    f.sound('deal');if(!i)s.score+=12;
  }
  s.note=(i?'电脑 · ':'你 · ')+s.note;
  f.burst(170,152,bomb?rose:mint,bomb?'危险':'安全',bomb?16:9);
  s.peek=s.peek.map(a=>a?.length>1?a.slice(1):null);
  s.used=false;
  if(!s.hp[i]||!s.deck.length){
    const win=s.hp[0]>s.hp[1]||(s.hp[0]===s.hp[1]&&s.kit[0][4]>=s.kit[1][4]);
    f.end(win,s.note+'，剩余生命 '+s.hp.join(' 比 '),s.score+(win?100+s.hp[0]*20:0));
  }else if(!i)wait(s);
}
function use(s,i,k,f){
  s.kit[i][k]--;f.motion(k===0?'peek':'draw',.32);f.sound(k===0?'radar':k===3?'rattle':'flipDisc');
  s.note=(i?'电脑':'你')+'使用了「'+kits[k]+'」';
  if(k===0)s.peek[i]=s.deck.slice(0,3);
  if(k===1){
    [s.deck[0],s.deck[1]]=[s.deck[1],s.deck[0]];
    for(const a of s.peek)if(a?.length>=2)[a[0],a[1]]=[a[1],a[0]];else if(a)a.length=0;
  }
  if(k===3){
    s.deck=shuffle(s.deck);s.peek=[null,null];
    f.burst(170,162,lilac,'牌堆重洗',12);
  }
  if(k===2){s.used=false;if(!i)wait(s);}else s.used=true;
}
export default arcade({id:'fuse',name:'拆弹对决',art:'🧨',accent:'#a06be8',light:'#ffe0f2',note:'探测、换位、洗牌，逆转危局',
  how:'轮流抽牌，每回合可先用一个工具：探测看前三张，换位调换前两张，跳过免抽，洗牌打乱牌堆。拆除自动触发，安全牌补工具。'},{
  start,act(s,key,f){
    if(s.wait)return;
    if(key==='cpu'){
      const a=s.kit[1],top=s.peek[1]?.[0];
      if(!s.used){
        if(top===1&&a[2])return use(s,1,2,f);
        if(top===1&&a[1]&&s.deck.length>1&&s.peek[1][1]!==1)use(s,1,1,f);
        else if(top===1&&a[3]&&s.deck.length>2)use(s,1,3,f);
        else if(top==null&&a[0])use(s,1,0,f);
        if(s.used){wait(s);return;}
      }
      drawCard(s,1,f);
    }else if(key==='take')drawCard(s,0,f);else use(s,0,+key,f);
  },
  draw(s,p,t){
    const {box,dot,txt,line,btn,face,glow}=p;p.sky('#43244c','#14182e',t);
    const cpuMood=s.lastEvt==='boom1'?'shock':s.wait?'think':'normal';
    face(34,33,1,19,cpuMood,!!s.wait);
    txt('电脑   '+'♥ '.repeat(s.hp[1])+'♡ '.repeat(Math.max(0,3-s.hp[1])),126,33,15,rose);
    box(238,20,90,26,'#141936cc',12,'#ffce6244');
    txt('拆除 × '+s.kit[1][4],283,33,13,gold);
    // Live danger probability & LED pips
    const bombs=s.deck.filter(Boolean).length,pct=s.deck.length?Math.round(bombs/s.deck.length*100):0;
    box(12,62,316,32,'#0d142cc8',12,pct>=50?rose:'#ffffff22');
    txt('余 '+s.deck.length+' 张 · 危险 '+bombs+' 张 · 引爆率 '+pct+'%',170,73,12.5,pct>=50?rose:cream);
    for(let i=0;i<s.deck.length;i++){
      const px=170-(s.deck.length-1)*7.5+i*15;
      dot(px,87,3.5,i<bombs?rose:'#73eed280');
    }
    // Top 3 upcoming cards
    for(let i=0;i<Math.min(s.deck.length,3);i++){
      const x=66+i*104+96*p.motion('draw')**2,b=s.peek[0]?.[i];
      p.g.save();p.g.translate(x,0);p.g.scale(Math.max(.04,Math.abs(Math.cos(p.motion('peek')*Math.PI))),1);p.g.translate(-x,0);
      if(!i)glow(x,164,58,b?rose:gold,.2);
      box(x-44,106,88,116,b==null?'#32395d':b?'#9d2e4c':'#136e63',14,i?'#ffffff28':gold);
      box(x-37,113,74,102,null,10,'#ffffff34');
      if(b){
        dot(x,169,21,ink);line(x,148,x+10,136,gold,3.8);
        const sp=4.5+Math.sin(t*14)*1.8;
        glow(x+12,134,14,gold,.55);dot(x+12,134,sp,rose);dot(x+12,134,sp*.5,gold);
        txt('!',x,170,19,gold);
      }else if(b===0){
        dot(x,165,22,mint);line(x-10,166,x-3,174,ink,4.5);line(x-3,174,x+11,156,ink,4.5);
      }else{
        for(let j=-2;j<=2;j++)line(x-24,164+j*12,x+24,142+j*12,'#ffffff14',4.5);
        txt('?',x,162,34,cream);
      }
      txt(i?'第 '+(i+1)+' 张':'下一张',x,205,11,i?cream:gold);p.g.restore();
    }
    box(18,236,304,28,'#0b142ecc',13,'#ffce6238');
    txt(s.note,170,250,13.5,gold,292);
    // Player status
    txt('你   '+'♥ '.repeat(s.hp[0])+'♡ '.repeat(Math.max(0,3-s.hp[0])),94,288,15.5,rose);
    box(212,275,116,26,'#141936cc',12,'#73eed244');
    txt('自动拆除 × '+s.kit[0][4],270,288,12.5,mint);
    // 4 tactical item buttons in a crisp row
    const btnColors=[blue,gold,lilac,mint];
    for(let i=0;i<4;i++){
      const x=10+i*81,label=kits[i]+'×'+s.kit[0][i];
      const ok=!s.wait&&!s.used&&s.kit[0][i]&&(i!==1||s.deck.length>1)&&(i!==3||s.deck.length>1);
      if(ok)btn(String(i),label,x,318,76,btnColors[i],42);
      else{box(x,318,76,42,'#171e3888',11,'#ffffff1a');txt(label,x+38,339,12.5,'#9b97b6');}
    }
    if(!s.wait)btn('take','抽取下一张',12,384,316,s.peek[0]?.[0]===1?rose:mint,52,s.peek[0]?.[0]===0);
    else txt('电脑思考中…',170,410,16,cream);
  }
});
