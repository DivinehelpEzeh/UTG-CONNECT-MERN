import fs from 'node:fs';
const raw=process.argv[2];if(!raw)throw new Error('Usage: node configure-vercel.mjs https://YOUR-RENDER-DOMAIN');
const url=new URL(raw);
if(url.protocol!=='https:'||url.pathname!=='/'||url.search||url.hash||url.username||url.password) throw new Error('Use the backend HTTPS base URL only.');
fs.writeFileSync(new URL('./vercel.json',import.meta.url),JSON.stringify({$schema:'https://openapi.vercel.sh/vercel.json',rewrites:[{source:'/api/:path*',destination:url.origin+'/api/:path*'},{source:'/(.*)',destination:'/index.html'}]},null,2)+'\n');
console.log('Created frontend/vercel.json. Deploy the frontend after setting the backend WEB_ORIGIN.');
