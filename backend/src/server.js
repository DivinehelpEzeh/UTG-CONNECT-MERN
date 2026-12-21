import 'dotenv/config';
import express from 'express';
import mongoose from 'mongoose';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import sharp from 'sharp';
import { randomBytes, createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {registerSocial} from './social.js';

const SCHOOL = ['School of ICT','School of Arts and Sciences','School of Business and Public Administration','School of Agriculture','School of Education','School of Medicine and Allied Health Sciences','School of Law','Other'];
const CATEGORY = ['Electronics','Books & study','Fashion','Food & drinks','Beauty & wellness','Services','Transport','Other'];
const PAYMENT = ['Cash','Wave','QMoney','Afrimoney','Bank transfer','Other'];
const production = process.env.NODE_ENV === 'production';
const origin = (process.env.WEB_ORIGIN || 'http://localhost:5173').replace(/\/$/,'');
const allowedOrigins=new Set([origin,...(process.env.WEB_ORIGINS||'').split(',').map(v=>v.trim().replace(/\/$/,'' )).filter(Boolean)]);
const idDigits = (process.env.UTG_ID_DIGITS || '8').split(',').map(Number).filter(n=>[7,8].includes(n));
const emailDomains = ['utg.edu.gm'];
const OTP_SECRET=process.env.OTP_SECRET || (production?'':'local-development-only');
if (!OTP_SECRET || (production && OTP_SECRET.length<32)) throw new Error('Set a random OTP_SECRET of at least 32 characters');
const verifyRequired = process.env.REQUIRE_EMAIL_VERIFICATION !== 'false';
const admins = (process.env.ADMIN_EMAILS || '').toLowerCase().split(',').map(x=>x.trim());
if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required');
if (production && !process.env.WEB_ORIGIN) throw new Error('Set WEB_ORIGIN');
if (production && !verifyRequired) throw new Error('Production requires email verification');
const emailProvider=(process.env.EMAIL_PROVIDER||'resend').toLowerCase();
if(!['brevo','resend'].includes(emailProvider))throw new Error('EMAIL_PROVIDER must be brevo or resend');
const emailConfigured=Boolean(process.env.EMAIL_FROM&&(emailProvider==='brevo'?process.env.BREVO_API_KEY:process.env.RESEND_API_KEY));
if(verifyRequired&&!emailConfigured)throw new Error('Configure EMAIL_FROM and the API key for your email provider; email verification cannot be disabled in production');
const hash = v => createHash('sha256').update(v).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const id = z.string().regex(/^[0-9a-f]{24}$/i);
const email = z.email().max(254).transform(v=>v.toLowerCase());
const password = z.string().min(10).max(72).refine(v=>Buffer.byteLength(v)<=72,'Password is too long');
const str = (max) => z.string().trim().min(1).max(max);
const { Schema } = mongoose;
const User = mongoose.model('User', new Schema({ firstName:String,lastName:String,name: {type:String,required:true}, email:{type:String,unique:true,required:true}, passwordHash:{type:String,required:true}, school:{type:String,enum:SCHOOL}, verifiedAt:Date,bio:{type:String,default:''},avatar:Schema.Types.ObjectId,activityReadAt:Date, role:{type:String,enum:['student','vendor','association','admin'],default:'student'}, status:{type:String,default:'active'} },{timestamps:true}));
const Session = mongoose.model('Session',new Schema({ digest:{type:String,unique:true},user:{type:Schema.Types.ObjectId,ref:'User',index:true},expiresAt:{type:Date,index:{expires:0}} }));
const AuthToken = mongoose.model('AuthToken',new Schema({digest:{type:String,unique:true},user:{type:Schema.Types.ObjectId,ref:'User'},purpose:String,expiresAt:{type:Date,index:{expires:0}}}));
const SignupCode = mongoose.model('SignupCode',new Schema({email:{type:String,unique:true},digest:String,attempts:{type:Number,default:0},expiresAt:{type:Date,index:{expires:0}},sentAt:Date}));
const Media = mongoose.model('Media',new Schema({owner:{type:Schema.Types.ObjectId,ref:'User'},data:Buffer,contentType:String,expiresAt:{type:Date,index:{expires:0}}},{timestamps:true}));
const Listing = mongoose.model('Listing',new Schema({seller:{type:Schema.Types.ObjectId,ref:'User',index:true},sellerName:String,school:String,title:String,type:{type:String,enum:['Goods','Service']},category:String,description:String,priceMinor:Number,negotiable:Boolean,payments:[String],paymentNote:String,whatsapp:String,images:[Schema.Types.ObjectId],status:{type:String,enum:['active','sold','withdrawn'],default:'active'},releaseAt:Date},{timestamps:true}));
Listing.schema.index({status:1,releaseAt:1,createdAt:-1});
const Save = mongoose.model('Save',new Schema({user:Schema.Types.ObjectId,target:Schema.Types.ObjectId,type:{type:String,enum:['listing','event']}},{timestamps:true})); Save.schema.index({user:1,target:1,type:1},{unique:true});
const Event = mongoose.model('Event',new Schema({author:Schema.Types.ObjectId,school:String,title:String,description:String,kind:String,date:Date,venue:String,feeMinor:Number,status:{type:String,default:'published'}},{timestamps:true}));
const Report = mongoose.model('Report',new Schema({user:Schema.Types.ObjectId,listing:Schema.Types.ObjectId,reason:String,status:{type:String,default:'open'}},{timestamps:true}));
const app = express(); app.disable('x-powered-by'); app.set('trust proxy', production ? 1 : false);
app.use(helmet({crossOriginResourcePolicy:{policy:'same-origin'}}));
app.use(express.json({limit:'100kb'}),cookieParser());
app.use('/api', (req,res,next)=>{res.set('Cache-Control','no-store'); if (!['GET','HEAD','OPTIONS'].includes(req.method) && !allowedOrigins.has(req.get('origin'))) return res.status(403).json({message:'Request origin not allowed.'}); next();});
app.use('/api',rateLimit({windowMs:60_000,limit:180,standardHeaders:'draft-8',legacyHeaders:false}));
const a=express.Router(); app.use('/api/v1',a);
const authLimit = rateLimit({windowMs:15*60_000,limit:20,standardHeaders:'draft-8',legacyHeaders:false,message:{message:'Too many attempts. Please try again later.'}});
const fail=(status,message)=>Object.assign(new Error(message),{status});
const publicUser=u=>({id:String(u._id),name:u.name,email:u.email,school:u.school,role:u.role,status:u.status,verified:Boolean(u.verifiedAt),bio:u.bio||'',avatar:u.avatar?'/api/v1/images/'+u.avatar:null});
const cookieOptions={httpOnly:true,secure:production,sameSite:'lax',path:'/',maxAge:14*24*60*60*1000};
async function session(req,res,u){ if(req.cookies.utgc) await Session.deleteOne({digest:hash(req.cookies.utgc)}); const secret=token(); await Session.create({digest:hash(secret),user:u._id,expiresAt:new Date(Date.now()+cookieOptions.maxAge)}); res.cookie('utgc',secret,cookieOptions); }
async function requireUser(req,res,next){const v=req.cookies.utgc;if(!v)throw fail(401,'Please sign in.');const s=await Session.findOne({digest:hash(v),expiresAt:{$gt:new Date()}}).populate('user');if(!s?.user||s.user.status!=='active'||(verifyRequired&&!s.user.verifiedAt))throw fail(401,'Please sign in.');req.user=s.user;next();}
async function admin(req,res,next){if(req.user.role!=='admin')throw fail(403,'Not permitted.');next();}
async function publisher(req,res,next){if(!['admin','association'].includes(req.user.role))throw fail(403,'Only approved associations may publish.');next();}
async function deliverEmail(to,subject,text){
  if(!emailConfigured)throw fail(503,'Email service is not configured.');
  let response;
  try{
    if(emailProvider==='brevo'){
      response=await fetch('https://api.brevo.com/v3/smtp/email',{
        method:'POST',
        headers:{'api-key':process.env.BREVO_API_KEY,'Content-Type':'application/json',accept:'application/json'},
        body:JSON.stringify({sender:{name:'UTG Connect',email:process.env.EMAIL_FROM},to:[{email:to}],subject,textContent:text}),
        signal:AbortSignal.timeout(10000)
      });
    }else{
      response=await fetch('https://api.resend.com/emails',{
        method:'POST',
        headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json'},
        body:JSON.stringify({from:process.env.EMAIL_FROM,to:[to],subject,text}),
        signal:AbortSignal.timeout(10000)
      });
    }
  }catch{throw fail(503,'Unable to send email right now. Please try again later.');}
  if(!response.ok){
    console.error('Email delivery request failed:',emailProvider,response.status);
    throw fail(503,'Unable to send email right now. Please try again later.');
  }
}
async function sendLink(u,purpose){
  const t=token();
  await AuthToken.deleteMany({user:u._id,purpose});
  await AuthToken.create({digest:hash(t),user:u._id,purpose,expiresAt:new Date(Date.now()+30*60000)});
  const url=origin+'/?'+(purpose==='verify'?'verify':'reset')+'='+t;
  await deliverEmail(u.email,purpose==='verify'?'Verify your UTG Connect email':'Reset your UTG Connect password','Open this link within 30 minutes: '+url+'\nIf you did not request this, ignore this message.');
}

a.get('/health',(_,res)=>res.status(mongoose.connection.readyState===1?200:503).json({ok:mongoose.connection.readyState===1}));
a.get('/config',(_,res)=>res.json({schools:SCHOOL,categories:CATEGORY,payments:PAYMENT,verifyRequired,emailDomains,idDigits}));
const codeDigest=(e,c)=>createHmac('sha256',OTP_SECRET).update(e+'|'+c).digest('hex');
async function sendSignupCode(e,c){
  if(!verifyRequired)return;
  await deliverEmail(e,'Your UTG Connect verification code','Your verification code is '+c+'. It expires three minutes after it was issued. Do not share it with anyone.');
}

a.post('/auth/send-code',authLimit,async(req,res)=>{const {email:e}=z.object({email}).parse(req.body);if(await User.exists({email:e}))throw fail(409,'An account already exists. Please sign in.');const existing=await SignupCode.findOne({email:e});if(existing&&Date.now()-existing.sentAt.getTime()<30000)throw fail(429,'Wait 30 seconds before requesting another code.');const c=verifyRequired?String(randomInt(0,1000000)).padStart(6,'0'):(process.env.DEV_EMAIL_CODE||'123456');const now=new Date();await SignupCode.findOneAndUpdate({email:e},{$set:{digest:codeDigest(e,c),attempts:0,sentAt:now,expiresAt:new Date(now.getTime()+180000)}},{upsert:true});try{await sendSignupCode(e,c);}catch(e2){await SignupCode.deleteOne({email:e,digest:codeDigest(e,c)});throw e2;}res.json({message:'Verification code sent.',expiresIn:180,expiresAt:new Date(now.getTime()+180000).toISOString()});});
a.post('/auth/signup',authLimit,async(req,res)=>{const b=z.object({firstName:str(40),lastName:str(40),email,password,school:z.enum(SCHOOL),role:z.enum(['student','vendor','association']),code:z.string().regex(/^\d{6}$/,'Enter the six-digit code')}).parse(req.body);if(await User.exists({email:b.email}))throw fail(409,'An account already exists. Please sign in.');const c=await SignupCode.findOneAndUpdate({email:b.email,expiresAt:{$gt:new Date()},attempts:{$lt:5}},{$inc:{attempts:1}},{new:true});if(!c)throw fail(400,'Code expired or too many attempts. Request another code.');if(!timingSafeEqual(Buffer.from(c.digest,'hex'),Buffer.from(codeDigest(b.email,b.code),'hex')))throw fail(400,'Incorrect verification code.');const consumed=await SignupCode.deleteOne({_id:c._id,digest:c.digest,expiresAt:{$gt:new Date()}});if(!consumed.deletedCount)throw fail(400,'This code is no longer valid. Request another code.');const initials=(b.firstName[0]+b.lastName[0]).toLowerCase();const m=b.email.match(/^([a-z]{2})([0-9]+)@utg\.edu\.gm$/);const standard=!!m&&m[1]===initials&&idDigits.includes(m[2].length);const isAdmin=admins.includes(b.email)&&verifyRequired;const active=isAdmin||(standard&&b.role==='student');const u=await User.create({firstName:b.firstName,lastName:b.lastName,name:b.firstName+' '+b.lastName,email:b.email,passwordHash:await bcrypt.hash(b.password,12),school:b.school,role:isAdmin?'admin':b.role,verifiedAt:new Date(),status:active?'active':'pending'});if(!active)return res.status(201).json({pending:true,message:'Email verified. Your registration is awaiting administrator approval.'});await session(req,res,u);res.status(201).json({user:publicUser(u)});});
a.post('/auth/login',authLimit,async(req,res)=>{const b=z.object({email,password:z.string().max(128)}).parse(req.body);const u=await User.findOne({email:b.email});if(!u||!(await bcrypt.compare(b.password,u.passwordHash)))throw fail(401,'Email or password is incorrect.');if(u.status==='pending')throw fail(403,'Your account is awaiting administrator approval.');if(u.status!=='active')throw fail(403,'Your account is not active. Contact the administrator.');if(verifyRequired&&!u.verifiedAt)throw fail(403,'Please verify your email before signing in.');await session(req,res,u);res.json({user:publicUser(u)});});
a.post('/auth/forgot',authLimit,async(req,res)=>{const {email:e}=z.object({email}).parse(req.body);const u=await User.findOne({email:e});if(u&&emailConfigured)await sendLink(u,'reset');res.json({message:'If the account exists, a reset link has been sent.'});});
a.post('/auth/reset',authLimit,async(req,res)=>{const b=z.object({token:z.string().min(40).max(100),password}).parse(req.body);const t=await AuthToken.findOneAndDelete({digest:hash(b.token),purpose:'reset',expiresAt:{$gt:new Date()}});if(!t)throw fail(400,'This reset link has expired or has already been used.');await User.findByIdAndUpdate(t.user,{passwordHash:await bcrypt.hash(b.password,12)});await Session.deleteMany({user:t.user});res.json({message:'Password updated. Please sign in.'});});
a.post('/auth/logout',async(req,res)=>{if(req.cookies.utgc)await Session.deleteOne({digest:hash(req.cookies.utgc)});res.clearCookie('utgc',{...cookieOptions,maxAge:undefined});res.json({ok:true});});
a.get('/me',requireUser,(req,res)=>res.json({user:publicUser(req.user)}));
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:4,fields:18,fieldSize:3000}});
const listingInput=z.object({title:str(100),type:z.enum(['Goods','Service']),category:z.enum(CATEGORY),description:str(1600),price:z.coerce.number().min(0).max(1000000),negotiable:z.enum(['true','false']).default('false'),payments:z.string().transform(v=>{try{return JSON.parse(v)}catch{return []}}).pipe(z.array(z.enum(PAYMENT)).min(1).max(6)),paymentNote:z.string().trim().max(200).default(''),whatsapp:z.string().trim().refine(v=>v===''||/^\+[1-9][0-9]{7,14}$/.test(v),'Enter a phone number including country code, e.g. +220...').default(''),school:z.enum(SCHOOL),releaseAt:z.string().optional().refine(v=>!v||Number.isFinite(Date.parse(v)),'Invalid drop date')});
const visibility={status:'active'};
const pictureRoutes=l=>l.images.map(i=>'/api/v1/images/'+i);
const showListing=(l,uid,saved)=>({id:String(l._id),sellerId:String(l.seller),sellerName:l.sellerName,school:l.school,title:l.title,type:l.type,category:l.category,description:l.description,price:l.priceMinor/100,negotiable:l.negotiable,payments:l.payments,paymentNote:l.releaseAt<=new Date()?l.paymentNote:'',whatsapp:l.status==='active'&&l.releaseAt<=new Date()?l.whatsapp:'',images:pictureRoutes(l),status:l.status,releaseAt:l.releaseAt,createdAt:l.createdAt,mine:String(l.seller)===String(uid),saved:saved.has(String(l._id))});
async function savesFor(uid,type){return new Set((await Save.find({user:uid,type}).select('target').lean()).map(s=>String(s.target)));}
const escapeRegex=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
a.get('/listings',requireUser,async(req,res)=>{const q=z.object({q:z.string().max(100).optional(),category:z.enum(CATEGORY).optional(),school:z.enum(SCHOOL).optional(),type:z.enum(['Goods','Service']).optional(),maxPrice:z.coerce.number().nonnegative().optional(),view:z.enum(['all','mine','saved']).default('all'),before:id.optional(),seller:id.optional()}).parse(req.query);const saved=await savesFor(req.user._id,'listing');const filter=q.view==='mine'?{seller:req.user._id,status:{$ne:'withdrawn'}}:q.view==='saved'?{...visibility,_id:{$in:[...saved]}}:{...visibility};if(q.seller&&q.view==='all')filter.seller=q.seller;if(q.q)filter.$or=[{title:{$regex:escapeRegex(q.q),$options:'i'}},{description:{$regex:escapeRegex(q.q),$options:'i'}}];if(q.category)filter.category=q.category;if(q.school)filter.school=q.school;if(q.type)filter.type=q.type;if(q.maxPrice!==undefined)filter.priceMinor={$lte:Math.round(q.maxPrice*100)};if(q.before)filter._id={...(filter._id||{}),$lt:q.before};const rows=await Listing.find(filter).sort({_id:-1}).limit(25).lean();res.json({items:rows.slice(0,24).map(l=>showListing(l,req.user._id,saved)),nextCursor:rows.length>24?String(rows[23]._id):null});});
a.post('/listings',requireUser,rateLimit({windowMs:60*60_000,limit:35}),upload.array('images',4),async(req,res)=>{const b=listingInput.parse(req.body);if(!req.files?.length)throw fail(400,'Upload at least one photo.');const buffers=[];for(const f of req.files){try{const im=sharp(f.buffer,{limitInputPixels:20_000_000});const info=await im.metadata();if(!['jpeg','png','webp','heif'].includes(info.format))throw Error('format');buffers.push(await im.rotate().resize(1100,1100,{fit:'inside',withoutEnlargement:true}).webp({quality:76}).toBuffer());}catch{throw fail(400,'Use valid JPEG, PNG or WebP photos under 5 MB.');}}const images=[];try{for(const data of buffers){const m=await Media.create({owner:req.user._id,data,contentType:'image/webp'});images.push(m._id);}const l=await Listing.create({seller:req.user._id,sellerName:req.user.name,school:b.school,title:b.title,type:b.type,category:b.category,description:b.description,priceMinor:Math.round(b.price*100),negotiable:b.negotiable==='true',payments:b.payments,paymentNote:b.paymentNote,whatsapp:b.whatsapp,images,releaseAt:b.releaseAt?new Date(b.releaseAt):new Date()});res.status(201).json({item:showListing(l,req.user._id,new Set())});}catch(e){await Media.deleteMany({_id:{$in:images}});throw e;}});
a.get('/images/:id',requireUser,async(req,res)=>{const imageId=id.parse(req.params.id);const m=await Media.findById(imageId);if(!m)throw fail(404,'Image not found.');const l=await Listing.findOne({images:m._id});if((!l||l.status==='withdrawn')&&!await social.canViewImage(m._id))throw fail(404,'Image not found.');res.type(m.contentType).send(m.data);});
a.patch('/listings/:id',requireUser,async(req,res)=>{const listingId=id.parse(req.params.id);const b=z.object({status:z.enum(['active','sold','withdrawn']).optional(),title:str(100).optional(),description:str(1600).optional(),price:z.number().nonnegative().max(1000000).optional()}).parse(req.body);const l=await Listing.findOne({_id:listingId,seller:req.user._id,status:{$ne:'withdrawn'}});if(!l)throw fail(404,'Listing not found.');if(b.status)l.status=b.status;if(b.title)l.title=b.title;if(b.description)l.description=b.description;if(b.price!==undefined)l.priceMinor=Math.round(b.price*100);await l.save();res.json({item:showListing(l,req.user._id,new Set())});});
a.put('/saves/:type/:id',requireUser,async(req,res)=>{const t=z.enum(['listing','event']).parse(req.params.type),i=id.parse(req.params.id),{saved}=z.object({saved:z.boolean()}).parse(req.body);const key={type:t,target:i,user:req.user._id};if(saved){const exists=await (t==='listing'?Listing:Event).exists({_id:i,status:t==='listing'?'active':'published'});if(!exists)throw fail(404,'Item not found.');await Save.updateOne(key,{$setOnInsert:key},{upsert:true});}else await Save.deleteOne(key);res.json({saved});});
a.post('/reports',requireUser,async(req,res)=>{const b=z.object({listing:id,reason:str(500)}).parse(req.body);if(!await Listing.exists({_id:b.listing}))throw fail(404,'Listing not found.');await Report.create({user:req.user._id,listing:b.listing,reason:b.reason});res.status(201).json({message:'Report submitted.'});});
a.get('/events',requireUser,async(req,res)=>{const q=z.object({school:z.string().max(80).optional(),saved:z.enum(['true','false']).optional()}).parse(req.query);const saved=await savesFor(req.user._id,'event');const filter={status:'published',date:{$gte:new Date()}};if(q.school)filter.school=q.school;if(q.saved==='true')filter._id={$in:[...saved]};const items=(await Event.find(filter).sort({date:1}).limit(100).lean()).map(e=>({...e,id:String(e._id),saved:saved.has(String(e._id))}));res.json({items});});
a.post('/events',requireUser,publisher,async(req,res)=>{const b=z.object({school:z.enum(['Campus-wide',...SCHOOL]),title:str(150),description:str(1600),kind:z.enum(['Event','Deadline','Announcement']),date:z.iso.datetime(),venue:z.string().max(120).default(''),fee:z.number().min(0).max(1000000).default(0)}).parse(req.body);if(req.user.role==='association'&&b.school!==req.user.school)throw fail(403,'You may only publish to your own school.');const e=await Event.create({...b,feeMinor:Math.round(b.fee*100),author:req.user._id});res.status(201).json({item:e});});
a.get('/admin/pending',requireUser,admin,async(req,res)=>res.json({items:(await User.find({status:'pending'}).sort({createdAt:1}).limit(100)).map(publicUser)}));
a.patch('/admin/users/:id',requireUser,admin,async(req,res)=>{const target=id.parse(req.params.id);const {status}=z.object({status:z.enum(['active','rejected'])}).parse(req.body);const u=await User.findOneAndUpdate({_id:target,status:'pending',verifiedAt:{$ne:null}},{$set:{status}},{new:true});if(!u)throw fail(404,'Pending request not found.');res.json({user:publicUser(u)});});
a.get('/moderation/reports',requireUser,admin,async(req,res)=>res.json({items:await Report.find({status:'open'}).sort({createdAt:-1}).limit(100).lean()}));
a.patch('/moderation/listings/:id',requireUser,admin,async(req,res)=>{const l=await Listing.findByIdAndUpdate(id.parse(req.params.id),{status:'withdrawn'});if(!l)throw fail(404,'Listing not found.');await Report.updateMany({listing:l._id},{status:'resolved'});res.json({ok:true});});
const social=registerSocial({a,requireUser,User,Media,Listing,Event,publicUser});
app.use('/api',(_,res)=>res.status(404).json({message:'Endpoint not found.'}));
app.use((e,req,res,next)=>{if(e instanceof z.ZodError)return res.status(400).json({message:e.issues[0]?.message||'Check the form.'});if(e instanceof multer.MulterError)return res.status(400).json({message:'Upload up to four images, 5 MB each.'});if(e.code===11000)return res.status(409).json({message:'This record already exists.'});if(e.status)return res.status(e.status).json({message:e.message});console.error('Request failed:',e.name);res.status(500).json({message:'Something went wrong. Please try again.'});});
await mongoose.connect(process.env.MONGODB_URI,{dbName:process.env.MONGODB_DB||'utg_connect',serverSelectionTimeoutMS:10000});
await Promise.all([User.init(),Session.init(),AuthToken.init(),SignupCode.init(),Listing.init(),Save.init(),Media.init(),Event.init(),Report.init(),...social.models.map(m=>m.init())]);
app.listen(Number(process.env.PORT)||4000,'0.0.0.0',()=>console.log('UTG Connect API ready'));

