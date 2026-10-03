const DT=require(__dirname+'/../src/core.js'); const fs=require('fs');
const f=process.argv[2];
const u8=new Uint8Array(fs.readFileSync(f)); const {text}=DT.decode(u8,'auto'); const lib=DT.load(text);
const out=DT.build(lib); const a=text.split('\r\n'),b=out.split('\r\n');
let n=0; for(let i=0;i<Math.max(a.length,b.length)&&n<5;i++) if(a[i]!==b[i]){console.log(i,JSON.stringify(a[i]),JSON.stringify(b[i]));n++}
console.log(a.length,b.length);
(async()=>{
const cols=DT.tableColumns(lib); const rows=[cols,...DT.tableRows(lib,lib.comps,cols)];
const rep=DT.importTable(lib,rows,{types:[cols,...DT.typeRows(lib,lib.comps,cols)]});
for(const c of lib.comps) if(DT.compChanged(c)) console.log(c.id,c.d.Name,DT.diffComp(c), JSON.stringify(c.o.uf.slice(0,50)).slice(0,0));
})();
