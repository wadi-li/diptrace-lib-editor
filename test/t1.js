const DT=require(__dirname+'/../src/core.js'); const fs=require('fs');
const files=process.argv.slice(2);
(async()=>{
for(const f of files){
  const u8=new Uint8Array(fs.readFileSync(f)); let t0=Date.now();
  const {text,encoding}=DT.decode(u8,'auto'); const lib=DT.load(text);
  const t1=Date.now(); const out=DT.build(lib); const t2=Date.now();
  const enc=DT.encode(out,encoding);
  console.log(f.split('/').pop(),encoding,lib.comps.length,'parse',t1-t0,'build',t2-t1,'identical',Buffer.compare(Buffer.from(enc.bytes),Buffer.from(u8))===0, 'bad',enc.bad.length);
  console.log(' sample', JSON.stringify(lib.comps[0].d).slice(0,400));
  console.log(' valid', DT.validate(lib,encoding).length, DT.validate(lib,encoding).slice(0,3));
  // xlsx round trip
  const cols=DT.tableColumns(lib); const rows=[cols,...DT.tableRows(lib,lib.comps,cols)];
  const blob=await DT.writeXlsx([{name:'Компоненты',rows,opts:{headerRows:1,autoFilter:true,freezeRows:1,freezeCols:4,textStyle:true}},{name:'Типы_UF',rows:[cols,...DT.typeRows(lib,lib.comps,cols)],opts:{headerRows:1}}]);
  const back=await DT.readXlsx(new Uint8Array(await blob.arrayBuffer()));
  const r2=back['Компоненты']; let diff=0; rows.forEach((r,i)=>r.forEach((v,j)=>{ if((r2[i]||[])[j]!==v && !(v===''&& (r2[i]||[])[j]===undefined)) diff++; }));
  console.log(' xlsx size',blob.size,'celldiff',diff);
  const rep=DT.importTable(lib,r2,{types:back['Типы_UF']}); console.log(' reimport',rep.changed,rep.cells,rep.errors.slice(0,3), rep.committed);
  const csv=DT.toCSV(rows); const rc=DT.parseCSV(csv); let d2=0; rows.forEach((r,i)=>r.forEach((v,j)=>{if((rc[i]||[])[j]!==v)d2++}));console.log(' csv diff',d2);
}
})();
