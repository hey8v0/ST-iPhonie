import {arcade,range,rand,shuffle,wait,ink,cream,gold,mint,rose,blue,lilac} from './playfield.js';
const lots=[
  {name:'海蓝刻花瓶',trait:'皇家珍藏'},
  {name:'月相怀表',trait:'精密机芯'},
  {name:'翡翠指环',trait:'传世孤品'},
  {name:'琥珀提灯',trait:'古董暖光'},
  {name:'海上日出',trait:'名家油画'},
  {name:'星砂王冠',trait:'王室遗珍'},
  {name:'珊瑚音乐盒',trait:'海港限定'},
  {name:'银月沙漏',trait:'神秘秘器'},
  {name:'星穹浑天仪',trait:'天文孤品'},
  {name:'琉璃蝶簪',trait:'工坊名作'},
];
const personas=['捡漏','激进','精算'];
function lot(s){
  const price=200+rand(15)*50;
  const bias=rand(15)*25-175;
  s.value=Math.max(100,price+bias);
  s.ref=price;s.price=50;s.lead=-1;s.out=[false,false,false,false];s.turn=0;s.shown=false;s.clue='';
  // Distinct AI bidder personalities: 小鹿 conservative, 阿梨 aggressive, 团子 analytical
  const styles=[-65,55,15];
  s.limits=[0,...range(3).map(i=>Math.round(.52*price+.48*s.value+rand(170)-105+styles[i]))];
  s.log='第 '+(s.round+1)+' 件 · '+lots[s.order[s.round]].name;
}
function start(){const s={order:shuffle(range(lots.length)).slice(0,6),cash:range(4).fill(1000),score:0,round:0,checks:2,won:0};lot(s);return s;}
function next(s,f){
  for(let n=0;n<4;n++){
    s.turn=(s.turn+1)%4;
    if(!s.out[s.turn]&&s.lead!==s.turn&&s.cash[s.turn]>=s.price+50){
      if(s.turn)wait(s);return;
    }
  }
  s.shown=true;
  if(s.lead>=0){
    const diff=s.value-s.price;
    s.cash[s.lead]+=diff;
    if(s.lead===0)s.won=(s.won||0)+1;
    f.shake(5,.22);f.ring(170,192,diff>=0?gold:rose,88,.42);
    f.banner(names[s.lead]+' 成交！'+(diff>=0?'盈利 +':'亏损 ')+diff,diff>=0?mint:rose,1.0,148);
  }else{
    f.banner('无人竞拍 · 流拍',blue,.85,148);
  }
  s.score=s.cash[0];f.sound('hammer');f.burst(170,225,gold,s.lead<0?'流拍':'落槌成交',14);
}
const names=['你','小鹿','阿梨','团子'];
function art(p,i){
  const {dot,line,poly,box,at,ring,glow}=p;
  if(i===0){
    dot(0,14,42,blue,43);box(-17,-54,34,62,blue,5);box(-26,-54,52,9,gold);box(-28,48,56,9,gold);
    for(let j=-1;j<2;j++)dot(23*j,16,8,'#365999',15);
    line(-16,-28,16,-28,cream,4);
  }else if(i===1){
    dot(0,-46,13,gold);dot(0,-46,8,ink);dot(0,7,48,gold);dot(0,7,41,cream);
    range(12).forEach(j=>at(0,7,j*Math.PI/6,()=>line(0,-35,0,-30,ink,2)));
    line(0,7,18,-12,ink,3);line(0,7,-18,-1,ink,4);dot(0,7,4,rose);
  }else if(i===2){
    dot(0,11,39,gold);dot(0,11,29,'#482532');poly([-31,-39,-15,-55,15,-55,31,-39,0,-6],mint);
    poly([-14,-39,0,-55,14,-39,0,-6],'#2bab8a');line(-28,-39,28,-39,cream);
  }else if(i===3){
    dot(0,-29,29,gold);dot(0,-29,24,'#482532');box(-31,-28,62,75,'#ff913e',12);
    glow(0,11,36,gold,.45);dot(0,11,19,cream,28);for(const y of [-31,42])box(-39,y,78,10,gold);
    line(0,-20,0,42,gold,6);
  }else if(i===4){
    box(-74,-51,148,102,gold,5);box(-64,-42,128,84,'#fd947c',0);dot(15,-7,24,cream);
    box(-64,6,128,36,'#5473a9',0);for(let j=0;j<5;j++)line(-10+j*3,9+j*7,34-j*3,9+j*7,gold);
  }else if(i===5){
    poly([-60,-35,-31,-10,0,-53,31,-10,60,-35,44,36,-44,36],gold);
    for(const a of [-1,0,1])dot(a*32,10,8,a?mint:rose,12);
    box(-48,32,96,12,cream,4);
  }else if(i===6){
    // 珊瑚音乐盒
    box(-46,-8,92,50,'#d95868',9,gold);box(-46,-26,92,20,'#f27d8b',7,gold);
    dot(0,-34,11,cream);line(0,-34,0,-8,gold,3);
    dot(-22,18,9,gold);dot(22,18,9,gold);line(-12,18,12,18,cream,2.5);
  }else if(i===7){
    // 银月沙漏
    box(-34,-50,68,9,blue,4);box(-34,41,68,9,blue,4);
    poly([-26,-41,26,-41,0,0,-26,41,26,41,0,0],'#c8dcff55',cream);
    poly([-14,-28,14,-28,0,-5],gold);poly([-18,41,18,41,0,16],gold);
    line(0,-2,0,18,gold,2);
  }else if(i===8){
    // 星穹浑天仪
    ring(0,0,44,gold,3.5);ring(0,0,32,blue,2.5);
    at(0,0,.55,()=>dot(0,0,44,'#0000',14));
    line(-44,0,44,0,gold,2.5);line(0,-44,0,44,gold,2.5);
    glow(0,0,20,gold,.6);dot(0,0,11,cream);box(-26,42,52,10,gold,4);
  }else{
    // 琉璃蝶簪
    line(-48,38,34,-44,gold,5);
    at(4,-14,-.5,()=>{
      dot(-22,-10,20,lilac,14);dot(22,-10,20,blue,14);
      dot(-16,12,13,mint,10);dot(16,12,13,rose,10);
      dot(0,0,6,gold,18);
    });
  }
}
export default arcade({id:'auction',name:'午夜拍卖行',art:'🏺',accent:'#f2b035',light:'#fff1c4',note:'10件珍品、鉴定与竞价博弈',
  how:'每人本金 1000，拍下立即按真价转卖。全场两次免费鉴定可看真价区间与成色，三位对手各有竞拍性格，六件拍完比余额。'},{
  start,act(s,k,f){
    if(s.wait)return;
    if(k==='check'){
      s.checks--;
      const qual=s.value>=s.ref+40?'成色极佳 · 估价偏低':s.value<=s.ref-40?'暗藏微瑕 · 估价偏高':'品相稳健 · 接近估价';
      s.clue='鉴定 '+(s.value-45)+'~'+(s.value+45)+' · '+qual;
      f.sound('radar');f.ring(170,182,blue,76,.38);return;
    }
    if(k==='next'){
      if(++s.round===6){const top=Math.max(...s.cash);f.end(s.cash[0]===top,'最高资产 '+top+'，你的资产 '+s.cash[0]+'（拍下 '+(s.won||0)+' 件）',s.cash[0]);}
      else {lot(s);f.motion('entrance',.5);f.sound('chime');}return;
    }
    const i=s.turn;
    if(k==='cpu')k=s.price+50<=s.limits[i]?'50':'pass';
    const who=names[i];
    if(k==='pass'){s.out[i]=true;s.log=who+' 放弃竞价';f.sound('tap');}
    else{s.price+=+k;s.lead=i;s.log=who+' 出价 '+s.price;f.sound('coin');f.burst(i?65+105*(i-1):170,i?98:335,gold,'+'+k,10);}
    next(s,f);
  },
  draw(s,p,t){
    const {txt,box,dot,face,btn,poly,glow}=p;p.sky('#381d3d','#201129',t);
    for(let i=1;i<4;i++){
      const x=i*108-46,active=s.turn===i&&!s.shown;
      const mood=s.out[i]?'out':s.lead===i?'happy':active?'think':'normal';
      box(x-49,8,98,70,s.lead===i?'#8a4528':ink,14,active?gold:'#ffffff22');
      face(x-26,34,i,15,mood,active);
      txt(names[i],x+17,24,13.5,cream);
      txt(personas[i-1],x+17,40,10,'#d4c2eb');
      txt(s.out[i]?'退出':s.cash[i],x+17,57,12.5,s.out[i]?rose:gold);
    }
    // Swaying museum spotlight
    const sway=Math.sin(t*1.2)*12;
    poly([130+sway*.3,84,210+sway*.3,84,304+sway,256,36+sway,256],'#ffd07318');
    glow(170,180,82,gold,.16);
    dot(170,250,92,'#e6af5b',12);dot(170,247,88,'#8e482c',10);
    const idx=Math.min(s.round,5),cur=lots[s.order[idx]];
    p.at(170,180-25*p.motion('entrance')+Math.sin(t*2.4)*2.5,-.22*p.motion('entrance'),()=>art(p,s.order[idx]),1-.32*p.motion('entrance'));
    box(46,88,248,24,'#140d24cc',12,'#ffce6244');
    txt(cur.name+' · '+cur.trait+'  ('+(idx+1)+'/6)',170,100,12.5,cream,238);
    txt(s.shown?'真价 '+s.value+'  '+(s.lead<0?'流拍':names[s.lead]+(s.value>=s.price?' 盈利 ':' 亏损 ')+Math.abs(s.value-s.price)):s.clue||'参考估价约 '+s.ref,170,281,s.clue&&!s.shown?13.5:16.5,gold,316);
    box(30,298,280,24,'#110c22b8',11);
    txt(s.log,170,310,13.5,cream,268);
    txt('余额 '+s.cash[0]+'      当前价 '+s.price,170,342,17.5,mint);
    if(s.shown)btn('next',s.round===5?'查看排名':'下一件拍品',20,388,300,gold,46);
    else if(!s.wait){
      if(s.checks&&!s.clue)btn('check','鉴定 × '+s.checks,10,364,155,blue,36);
      btn('pass','弃拍',175,364,155,ink,36);
      [50,100,200].forEach((n,i)=>{if(s.cash[0]>=s.price+n)btn(String(n),'加 '+n,10+109*i,410,102,gold,38);});
    }else txt('竞价中…',170,406,15,cream);
  }
});
