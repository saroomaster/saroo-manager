import json,re
src='src/'
t=open(src+'template.html').read()
names=[l.rstrip("\n") for l in open("data/boxart_names.txt",encoding="utf-8") if l.strip()]
ser=open('data/serial_boxart.json',encoding='utf-8').read()
box='window.BOXART_SERIALS='+ser.replace('</','<\\/')+';window.BOXART_NAMES='+json.dumps(names,ensure_ascii=False,separators=(',',':')).replace('</','<\\/')+';'
core=open(src+'core.js').read(); app=open(src+'app.js').read()
for x in (core,app): assert '</script' not in x.lower()
t=t.replace('/*BOXART*/',box).replace('/*CORE*/',core).replace('/*APP*/',app)
open('dist/index.html','w').write(t); print(len(t))
