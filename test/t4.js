const DT=require(__dirname+'/../src/core.js'); const fs=require('fs');
(async()=>{
const f=process.argv[2];
const u8=new Uint8Array(fs.readFileSync(f)); const {text}=DT.decode(u8,'auto'); const lib=DT.load(text);
const cols=DT.tableColumns(lib); const rows=[cols,...DT.tableRows(lib,lib.comps,cols)];
const blob=await DT.writeXlsx([{name:'Компоненты',rows,opts:{headerRows:1,autoFilter:true,freezeRows:1,freezeCols:4,textStyle:true,validations:[{ref:'B2:B5000',list:'DEL,NEW'}]}},{name:'Типы_UF',rows:[cols,...DT.typeRows(lib,lib.comps,cols)],opts:{headerRows:1}}]);
const out=require('path').join(require('os').tmpdir(),'dtlib_t4.xlsx'); console.log('xlsx:',out); fs.writeFileSync(out,Buffer.from(await blob.arrayBuffer()));
if(process.argv[3]){const back=await DT.readXlsx(new Uint8Array(fs.readFileSync(process.argv[3])));
 const r2=back['Компоненты']; let diff=0,ex=[]; rows.forEach((r,i)=>r.forEach((v,j)=>{const w=(r2[i]||[])[j]; if((w===undefined?'':w)!==v){diff++; if(ex.length<5)ex.push([i,cols[j],v,w])}}));
 console.log(Object.keys(back),'diff',diff,ex);
 const rep=DT.importTable(lib,r2,{types:back['Типы_UF']}); console.log('reimport changed',rep.changed,rep.errors.slice(0,2));}
})();
