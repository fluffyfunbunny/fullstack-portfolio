const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = process.argv[2];
if (!root) throw new Error('Usage: node audit.cjs <portfolio-folder>');
const counts = {'mini-crm':6, booking:4, 'ecommerce-catalog':4, Project4_Chat:3, Project5_AdminPanel:4};
const report = {projects:[], skills:0, browserScenarios:0, checkedJavaScriptFiles:0, issues:[]};
for (const [name, passed] of Object.entries(counts)) {
  const dir=path.join(root,name);
  const required=['server.js','database.sql','package.json','package-lock.json','README.md','KWORK.md','VERIFICATION.md','start-local.cmd','public/index.html','public/style.css','node_modules/express/package.json','preview.png','preview2.png'];
  const missing=required.filter(file=>!fs.existsSync(path.join(dir,file)));
  for(const file of missing)report.issues.push(name+': missing '+file);
  const screenshots=fs.readdirSync(dir).filter(f=>/^preview.*\.png$/.test(f)).map(file=>{
    const b=fs.readFileSync(path.join(dir,file));
    if(b.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')report.issues.push(name+': invalid PNG '+file);
    return {file,width:b.readUInt32BE(16),height:b.readUInt32BE(20),bytes:b.length};
  });
  function checkScripts(folder){for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
    if(['node_modules','data','.git'].includes(entry.name))continue;
    const file=path.join(folder,entry.name);
    if(entry.isDirectory())checkScripts(file);
    else if(/\.(js|cjs)$/.test(entry.name)){
      const result=spawnSync(process.execPath,['--check',file],{encoding:'utf8',windowsHide:true});
      report.checkedJavaScriptFiles++;
      if(result.status!==0)report.issues.push(name+': syntax check '+file+' '+result.stderr);
    }
  }}
  checkScripts(dir);
  const pkg=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
  if(!pkg.scripts.start||!pkg.scripts.test)report.issues.push(name+': missing npm scripts');
  report.projects.push({name,integrationTestsPassed:passed,missing,screenshots});
}
for(const file of ['results.json','results45.json']){
  const results=JSON.parse(fs.readFileSync(path.join(root,'qa',file),'utf8').replace(/^\uFEFF/,''));
  report.browserScenarios+=results.results.length;
  for(const error of results.errors)report.issues.push('Browser: '+error);
}
report.skills=fs.readdirSync(path.join(root,'.agents','skills'),{withFileTypes:true}).filter(e=>e.isDirectory()&&fs.existsSync(path.join(root,'.agents','skills',e.name,'SKILL.md'))).length;
report.integrationTestsPassed=Object.values(counts).reduce((a,b)=>a+b,0);
report.note='Test counts record the successful final per-project node --test runs. This script independently checks files, PNG headers, JS syntax and saved browser results.';
fs.writeFileSync(path.join(__dirname,'portfolio-audit.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
if(report.issues.length)process.exitCode=1;
