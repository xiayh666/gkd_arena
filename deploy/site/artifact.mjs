// Pipe the temporary, download-only location to the restricted command's
// stdin. Never expose the Actions token, the URL or a request error in logs.
const {GITHUB_REPOSITORY:repo,GH_TOKEN:token}=process.env;
const id=process.argv[2];
if(repo!=='xiayh666/gkd_arena'||!/^[0-9]+$/.test(id)||!token)process.exit(1);
try {
  const res=await fetch('https://api.github.com/repos/'+repo+'/actions/artifacts/'+id+'/zip',{
    headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'},
    redirect:'manual',signal:AbortSignal.timeout(12000),
  });
  if(res.status!==302)throw Error();
  const url=new URL(res.headers.get('location'));
  if(url.protocol!=='https:' || url.username || url.password || url.port || url.hash || !url.search ||
     !/^productionresultssa[a-z0-9]{1,16}\.blob\.core\.windows\.net$/.test(url.hostname) ||
     url.href.length>8192)throw Error();
  process.stdout.write(url.href+'\n');
} catch {
  // No location. The receiver will signal that a stream is required.
  console.error('Direct artifact link unavailable. Using the verified SSH stream.');
}
