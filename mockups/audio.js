// שמע משותף לעמודי המוקאפ. אנגלית: קבצים מוקלטים (Ivy) מ-content/audio, ואם אין קובץ – הקול של הדפדפן.
let AUDIO={normal:{},slow:{}};
const player=new Audio();
const audioReady=fetch('/content/audio/index.json').then(r=>r.ok?r.json():null).then(j=>{if(j)AUDIO=j}).catch(()=>{});
const audioFor=(text,rate=.85)=>AUDIO[rate<.7?'slow':'normal'][text];

// כל מעבר בין מסכים קורא לזה, כדי שלא יישאר קול מהמסך הקודם.
function stopSound(){
  window.speechSynthesis?.cancel();
  player.pause();
}
function browserSpeak(text,rate,lang='en-US'){
  if(!window.speechSynthesis)return;
  const u=new SpeechSynthesisUtterance(text);u.lang=lang;u.rate=rate;speechSynthesis.speak(u);
}
function speak(text,rate=.85){
  stopSound();
  const file=audioFor(text,rate);
  if(!file)return browserSpeak(text,rate);
  player.src='/content/audio/'+file;
  player.play().catch(e=>{if(e.name!=='AbortError')browserSpeak(text,rate)});
}
function nextScreen(el){
  stopSound();
  const all=[...document.querySelectorAll('figure')], i=all.indexOf(el.closest('figure'));
  (all[i+1]||document.body).scrollIntoView({behavior:'smooth',block:all[i+1]?'center':'start'});
}
addEventListener('pagehide',stopSound);
