// אוסף את כל הטקסטים באנגלית שהאתר משמיע. מריצים בקונסולה של האתר, והתוצאה נשמרת ב-content/site_texts.json.
// צריך להריץ מחדש רק כשמשנים את התוכן שכתוב בתוך index.html.
(()=>{
  const texts=new Set(),ssml={};
  const add=t=>{if(t)texts.add(t)};
  CH.forEach(ch=>ch.w.forEach(w=>add(w[0])));
  SENT.flat().forEach(add);
  // אותיות: האתר שולח כתיב כמו "bee", ול-Polly אומרים במפורש לקרוא את האות
  LET.forEach(l=>{
    const name=`<say-as interpret-as="characters">${l[0]}</say-as>`,both=`${l[1]}. ${l[3]}`;
    add(l[1]);add(l[3]);add(both);
    ssml[l[1]]=name;ssml[both]=`${name}. ${l[3]}`;
  });
  SW.forEach(w=>add(w[0]));
  const talk=items=>items.forEach(it=>{
    add(it.bot);add(it.reply||'Great job!');
    if(it.model){add('Good try! Say: '+it.model);add('That is OK. We can say: '+it.model);add('Try: '+it.model)}
  });
  G.forEach(g=>{
    g.ex.forEach(e=>add(e[0]));
    g.gap.forEach(([s,o,a])=>add(s.replace('___',o[a])));
    g.asm.forEach(a=>add(a[0]));
    talk(g.talk);
  });
  talk(FREE);talk(STORYTALK);
  PV.forEach(p=>add(p[0]));
  PPAIRS.forEach(p=>add(p[0]));
  ODD.forEach(([ws])=>ws.forEach(add));
  CHSH.forEach(c=>add(c[0]));
  SENTS6.forEach(([s,a])=>add(s.replace('___',a)));
  Object.values(TEXTS).forEach(T=>{T.lines.forEach(add);add(T.lines.join(' '));T.q.forEach(q=>{add(q[0]);q[1].forEach(add)})});
  ['Good try!','Great job!','Super! You are a star!','Super!',"Let's read short words!","Let's learn the ABC!",
   'Now the whole ABC!',"Let's go!",'Pick a word group.',"Let's learn grammar!",
   'Great talking with you!','Great talking about the stories!'].forEach(add);
  return {texts:[...texts],ssml};
})()
