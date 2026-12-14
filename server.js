const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const root = __dirname;
const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, 'data'));
fs.mkdirSync(dataDir, { recursive:true });
const serverUrlFile = path.join(dataDir, 'attendly-url.txt');
const teacherDb = new DatabaseSync(path.join(dataDir,'teachers.sqlite'));
const studentDb = new DatabaseSync(path.join(dataDir,'students.sqlite'));
const attendanceDb = new DatabaseSync(path.join(dataDir,'attendance.sqlite'));
for (const db of [teacherDb,studentDb,attendanceDb]) db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
teacherDb.exec(`CREATE TABLE IF NOT EXISTS teachers(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,name TEXT NOT NULL,department TEXT NOT NULL,password_hash TEXT NOT NULL,created_at TEXT NOT NULL)`);
studentDb.exec(`CREATE TABLE IF NOT EXISTS students(id TEXT PRIMARY KEY,roll TEXT NOT NULL UNIQUE,name TEXT NOT NULL,email TEXT NOT NULL DEFAULT '',password_hash TEXT NOT NULL,created_at TEXT NOT NULL)`);
studentDb.exec(`CREATE TABLE IF NOT EXISTS enrollments(student_id TEXT NOT NULL,class_id TEXT NOT NULL,PRIMARY KEY(student_id,class_id))`);
attendanceDb.exec(`CREATE TABLE IF NOT EXISTS classes(id TEXT PRIMARY KEY,name TEXT NOT NULL,code TEXT NOT NULL UNIQUE,room TEXT NOT NULL,time TEXT NOT NULL,color TEXT NOT NULL DEFAULT 'purple')`);
attendanceDb.exec(`CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,class_id TEXT NOT NULL,teacher_id TEXT NOT NULL,date TEXT NOT NULL,code TEXT NOT NULL,previous_code TEXT,previous_expires INTEGER,expires_at INTEGER NOT NULL,refresh_seconds INTEGER NOT NULL,started_at TEXT NOT NULL,ended_at TEXT)`);
attendanceDb.exec(`CREATE TABLE IF NOT EXISTS attendance(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,student_id TEXT NOT NULL,roll TEXT NOT NULL,student_name TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'Present',checked_at TEXT NOT NULL,UNIQUE(session_id,student_id))`);
const demoClasses=[['cs201','Data Structures','CS 201','Block A · Room 204','09:00','purple'],['cs305','Database Systems','CS 305','Block B · Room 108','10:30','green'],['cs110','Intro to Programming','CS 110','Lab 3 · Main Building','13:00','orange'],['cs407','Machine Learning','CS 407','Block A · Room 301','14:30','blue']];
if(attendanceDb.prepare('SELECT COUNT(*) AS n FROM classes').get().n===0){const ins=attendanceDb.prepare('INSERT INTO classes(id,name,code,room,time,color) VALUES(?,?,?,?,?,?)');for(const row of demoClasses)ins.run(...row);}
const tokens=new Map();
const port=Number(process.env.PORT||4173),host=process.env.HOST||(process.env.NODE_ENV==='production'?'0.0.0.0':'127.0.0.1');
const demoMode=process.env.DEMO_MODE==='true';
const localDate=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const campusLat=Number(process.env.CAMPUS_LAT),campusLng=Number(process.env.CAMPUS_LNG),campusRadius=Number(process.env.CAMPUS_RADIUS_METERS||150);
function distanceMeters(lat1,lng1,lat2,lng2){const rad=n=>n*Math.PI/180,R=6371000,dLat=rad(lat2-lat1),dLng=rad(lng2-lng1),a=Math.sin(dLat/2)**2+Math.cos(rad(lat1))*Math.cos(rad(lat2))*Math.sin(dLng/2)**2;return 2*R*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));}
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml'};
const respond=(res,status,data,headers={})=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(data));};
const fail=(res,status,message)=>respond(res,status,{error:message});
const hashPassword=password=>{const salt=crypto.randomBytes(16);return salt.toString('hex')+':'+crypto.scryptSync(password,salt,64).toString('hex');};
const passwordMatches=(password,stored)=>{try{const [saltHex,hashHex]=stored.split(':');const expected=Buffer.from(hashHex,'hex'),actual=crypto.scryptSync(password,Buffer.from(saltHex,'hex'),64);return expected.length===actual.length&&crypto.timingSafeEqual(expected,actual);}catch{return false;}};
if(demoMode){
  if(teacherDb.prepare('SELECT COUNT(*) AS n FROM teachers').get().n===0){
    teacherDb.prepare('INSERT INTO teachers VALUES(?,?,?,?,?,?)').run(crypto.randomUUID(),process.env.DEMO_TEACHER_EMAIL||'demo.teacher@attendly.local','Demo Faculty','Computer Science',hashPassword(process.env.DEMO_TEACHER_PASSWORD||'AttendlyDemo2026!'),new Date().toISOString());
  }
  if(studentDb.prepare('SELECT COUNT(*) AS n FROM students').get().n===0){
    const demoId=crypto.randomUUID();
    studentDb.prepare('INSERT INTO students(id,roll,name,email,password_hash,created_at) VALUES(?,?,?,?,?,?)').run(demoId,'1001','Demo Student','',hashPassword('student123'),new Date().toISOString());
    const enroll=studentDb.prepare('INSERT INTO enrollments(student_id,class_id) VALUES(?,?)');
    for(const c of attendanceDb.prepare('SELECT id FROM classes').all())enroll.run(demoId,c.id);
  }
}
const cookieHeader=(token,clear=false)=>`attendly_session=${clear?'':token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${clear?0:86400}${process.env.NODE_ENV==='production'?' ; Secure':''}`;
function auth(req){const raw=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('attendly_session='));const token=raw?.slice('attendly_session='.length);return token?tokens.get(token):null;}
function requireRole(req,res,roles){const user=auth(req);if(!user){fail(res,401,'Please sign in again.');return null;}if(roles&&!roles.includes(user.role)){fail(res,403,'This account does not have access to that action.');return null;}return user;}
async function body(req){let value='';for await(const chunk of req){value+=chunk;if(value.length>3_000_000)throw new Error('Request is too large.');}if(req.headers['content-type']?.includes('text/csv'))return{csv:value};return value?JSON.parse(value):{};}
function newToken(user,res){const token=crypto.randomBytes(32).toString('hex');tokens.set(token,user);res.setHeader('Set-Cookie',cookieHeader(token));}
function publicTeacher(row){return{role:'teacher',id:row.id,email:row.email,name:row.name,department:row.department};}
function publicStudent(row){const classIds=studentDb.prepare('SELECT class_id FROM enrollments WHERE student_id=?').all(row.id).map(x=>x.class_id);return{role:'student',id:row.id,roll:row.roll,name:row.name,email:row.email,classIds};}
function rotateSession(session){const now=Date.now();if(session.ended_at)return session;if(session.expires_at<=now){const previous=session.code,code=String(crypto.randomInt(100000,1000000));attendanceDb.prepare('UPDATE sessions SET previous_code=?,previous_expires=?,code=?,expires_at=? WHERE id=?').run(previous,now+15000,code,now+session.refresh_seconds*1000,session.id);return attendanceDb.prepare('SELECT * FROM sessions WHERE id=?').get(session.id);}return session;}
function sessionView(row){return{id:row.id,classId:row.class_id,code:row.code,expiresAt:row.expires_at,duration:row.refresh_seconds,ended:!!row.ended_at};}
function getClassRows(){return attendanceDb.prepare('SELECT * FROM classes ORDER BY time').all().map(c=>({...c,students:studentDb.prepare('SELECT COUNT(*) AS n FROM enrollments WHERE class_id=?').get(c.id).n}));}
function getAttendance(user,date,classId){const day=date||new Date().toISOString().slice(0,10);let sessions;if(user.role==='teacher'){sessions=attendanceDb.prepare(`SELECT s.*,c.name AS class_name FROM sessions s JOIN classes c ON c.id=s.class_id WHERE s.date=? AND (?='all' OR s.class_id=?) ORDER BY c.time`).all(day,classId||'all',classId||'all');}else{const enrolled=studentDb.prepare('SELECT class_id FROM enrollments WHERE student_id=?').all(user.id).map(x=>x.class_id);if(!enrolled.length)return[];sessions=attendanceDb.prepare(`SELECT s.*,c.name AS class_name FROM sessions s JOIN classes c ON c.id=s.class_id WHERE s.date=? ORDER BY c.time`).all(day).filter(s=>enrolled.includes(s.class_id)&&(classId==='all'||s.class_id===classId));}
  const out=[];for(const s of sessions){if(user.role==='teacher'){for(const stu of studentDb.prepare(`SELECT st.id,st.roll,st.name FROM students st JOIN enrollments e ON e.student_id=st.id WHERE e.class_id=? ORDER BY CAST(st.roll AS INTEGER),st.roll`).all(s.class_id)){const record=attendanceDb.prepare('SELECT checked_at FROM attendance WHERE session_id=? AND student_id=?').get(s.id,stu.id);out.push({roll:stu.roll,student:stu.name,className:s.class_name,date:s.date,time:record?new Date(record.checked_at).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):'—',status:record?'Present':'Absent'});}}else{const record=attendanceDb.prepare('SELECT checked_at FROM attendance WHERE session_id=? AND student_id=?').get(s.id,user.id);out.push({roll:user.roll,student:user.name,className:s.class_name,date:s.date,time:record?new Date(record.checked_at).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):'—',status:record?'Present':'Absent'});}}
  return out;}
function getStudentOverview(user){
  const enrolled=studentDb.prepare('SELECT class_id FROM enrollments WHERE student_id=?').all(user.id).map(x=>x.class_id);
  if(!enrolled.length)return {stats:{today:0,attended:0,missed:0,rate:0,classes:0,total:0},activity:[],weekly:[]};
  const sessions=attendanceDb.prepare(`SELECT s.id,s.class_id,s.date,s.started_at,c.name AS class_name FROM sessions s JOIN classes c ON c.id=s.class_id ORDER BY s.started_at DESC`).all().filter(s=>enrolled.includes(s.class_id));
  let attended=0,todayPresent=0;
  const day=localDate(),activity=[];
  for(const session of sessions){
    const present=!!attendanceDb.prepare('SELECT 1 FROM attendance WHERE session_id=? AND student_id=?').get(session.id,user.id);
    if(present){attended++;if(session.date===day)todayPresent++;}
    if(activity.length<5)activity.push({name:present?'Attendance recorded':'Class period complete',message:`${present?'You attended':'You were absent from'} ${session.class_name}.`,time:session.date,tone:present?'green':'rose',icon:present?'✓':'!'});
  }
  const weekly=[];
  for(let offset=4;offset>=0;offset--){
    const dateObj=new Date();dateObj.setDate(dateObj.getDate()-offset);
    const dayKey=`${dateObj.getFullYear()}-${String(dateObj.getMonth()+1).padStart(2,'0')}-${String(dateObj.getDate()).padStart(2,'0')}`;
    const daily=sessions.filter(session=>session.date===dayKey);
    const presentCount=daily.filter(session=>attendanceDb.prepare('SELECT 1 FROM attendance WHERE session_id=? AND student_id=?').get(session.id,user.id)).length;
    weekly.push({label:dateObj.toLocaleDateString('en-US',{weekday:'short'}),rate:daily.length?Math.round(presentCount/daily.length*100):0});
  }
  const total=sessions.length;
  return {stats:{today:todayPresent,attended,missed:total-attended,rate:total?Math.round(attended/total*1000)/10:0,classes:enrolled.length,total},activity,weekly};
}
function parseCsv(line){const values=[];let current='',quoted=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'&&quoted&&line[i+1]==='"'){current+='"';i++;}else if(c==='"')quoted=!quoted;else if(c===','&&!quoted){values.push(current.trim());current='';}else current+=c;}values.push(current.trim());return values;}

const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,`http://${req.headers.host||'localhost'}`),pathname=url.pathname;
  if(pathname.startsWith('/api/')){
    try{
      if(req.method==='GET'&&pathname==='/api/status')return respond(res,200,{setupRequired:!demoMode&&teacherDb.prepare('SELECT COUNT(*) AS n FROM teachers').get().n===0,demoMode});
      if(req.method==='POST'&&pathname==='/api/setup'){const data=await body(req);if(teacherDb.prepare('SELECT COUNT(*) AS n FROM teachers').get().n!==0)return fail(res,409,'Initial setup has already been completed.');if(!data.name||!data.email||String(data.password||'').length<10)return fail(res,400,'Enter your name, email, and a password with at least 10 characters.');const id=crypto.randomUUID();teacherDb.prepare('INSERT INTO teachers VALUES(?,?,?,?,?,?)').run(id,data.email.trim().toLowerCase(),data.name.trim(),(data.department||'Faculty').trim(),hashPassword(data.password),new Date().toISOString());if(studentDb.prepare('SELECT COUNT(*) AS n FROM students').get().n===0){const demoId=crypto.randomUUID();studentDb.prepare('INSERT INTO students(id,roll,name,email,password_hash,created_at) VALUES(?,?,?,?,?,?)').run(demoId,'1001','Example Student','',hashPassword('student123'),new Date().toISOString());const enroll=studentDb.prepare('INSERT INTO enrollments(student_id,class_id) VALUES(?,?)');for(const c of attendanceDb.prepare('SELECT id FROM classes').all())enroll.run(demoId,c.id);}const user=publicTeacher(teacherDb.prepare('SELECT * FROM teachers WHERE id=?').get(id));newToken(user,res);return respond(res,201,{user},{'Set-Cookie':res.getHeader('Set-Cookie')});}
      if(req.method==='POST'&&pathname==='/api/login'){const data=await body(req),role=data.role==='teacher'?'teacher':'student',id=String(data.id||'').trim().toLowerCase();const row=role==='teacher'?teacherDb.prepare('SELECT * FROM teachers WHERE email=?').get(id):studentDb.prepare('SELECT * FROM students WHERE lower(roll)=?').get(id);if(!row||!passwordMatches(String(data.password||''),row.password_hash))return fail(res,401,'Those sign-in details do not match an account.');const user=role==='teacher'?publicTeacher(row):publicStudent(row);newToken(user,res);return respond(res,200,{user},{'Set-Cookie':res.getHeader('Set-Cookie')});}
      if(req.method==='POST'&&pathname==='/api/logout'){const user=auth(req);const raw=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('attendly_session='));if(raw)tokens.delete(raw.slice('attendly_session='.length));return respond(res,200,{ok:true},{'Set-Cookie':cookieHeader('',true)});}
      if(req.method==='GET'&&pathname==='/api/me'){const user=auth(req);return user?respond(res,200,{user}):fail(res,401,'Not signed in.');}
      if(req.method==='GET'&&pathname==='/api/classes'){const user=requireRole(req,res,['teacher','student']);if(!user)return;const rows=getClassRows();return respond(res,200,user.role==='student'?rows.filter(c=>user.classIds.includes(c.id)):rows);}
      if(req.method==='GET'&&pathname==='/api/overview'){const user=requireRole(req,res,['student']);if(!user)return;return respond(res,200,getStudentOverview(user));}
      if(req.method==='POST'&&pathname==='/api/classes'){const user=requireRole(req,res,['teacher']);if(!user)return;if(demoMode)return fail(res,403,'Class management is disabled in the public demo.');const d=await body(req);if(!d.name||!d.room)return fail(res,400,'Enter a class name and room.');const id='class-'+crypto.randomUUID(),code=(d.code||d.name.split(/\s+/).map(x=>x[0]).join('').slice(0,3).toUpperCase()+' '+(200+getClassRows().length)).trim();attendanceDb.prepare('INSERT INTO classes(id,name,code,room,time,color) VALUES(?,?,?,?,?,?)').run(id,d.name.trim(),code,d.room.trim(),d.time||'14:00',d.color||'purple');return respond(res,201,{class:getClassRows().find(c=>c.id===id)});}
      if(req.method==='POST'&&pathname==='/api/accounts'){const user=requireRole(req,res,['teacher']);if(!user)return;if(demoMode)return fail(res,403,'Account management is disabled in the public demo.');const d=await body(req);if(!d.name||!d.password||String(d.password).length<8)return fail(res,400,'Enter a name and a password with at least 8 characters.');if(d.role==='teacher'){if(!d.email)return fail(res,400,'Enter a teacher email.');const id=crypto.randomUUID();try{teacherDb.prepare('INSERT INTO teachers VALUES(?,?,?,?,?,?)').run(id,d.email.trim().toLowerCase(),d.name.trim(),(d.department||'Faculty').trim(),hashPassword(d.password),new Date().toISOString());}catch{return fail(res,409,'That teacher email is already in use.');}return respond(res,201,{ok:true});}if(!d.roll)return fail(res,400,'Enter the student roll number.');const id=crypto.randomUUID();try{studentDb.prepare('INSERT INTO students(id,roll,name,email,password_hash,created_at) VALUES(?,?,?,?,?,?)').run(id,d.roll.trim(),d.name.trim(),d.email||'',hashPassword(d.password),new Date().toISOString());const enroll=studentDb.prepare('INSERT INTO enrollments(student_id,class_id) VALUES(?,?)');for(const classId of d.classIds||[])enroll.run(id,classId);}catch{return fail(res,409,'That student roll number is already in use.');}return respond(res,201,{ok:true});}
      if(req.method==='POST'&&pathname==='/api/students/import'){const user=requireRole(req,res,['teacher']);if(!user)return;if(demoMode)return fail(res,403,'Student import is disabled in the public demo.');const d=await body(req),lines=String(d.csv||'').split(/\r?\n/).filter(x=>x.trim());if(lines.length<2)return fail(res,400,'CSV needs a header and at least one student row.');const header=parseCsv(lines[0]).map(x=>x.toLowerCase());const ix={roll:header.indexOf('roll'),name:header.indexOf('name'),password:header.indexOf('password'),classes:header.indexOf('classes'),email:header.indexOf('email')};if(ix.roll<0||ix.name<0||ix.password<0)return fail(res,400,'CSV columns required: roll,name,password. Optional columns: email,classes.');let added=0,skipped=0;for(const line of lines.slice(1)){const row=parseCsv(line),roll=row[ix.roll],name=row[ix.name],password=row[ix.password];if(!roll||!name||!password||studentDb.prepare('SELECT 1 FROM students WHERE roll=?').get(roll)){skipped++;continue;}const id=crypto.randomUUID();studentDb.prepare('INSERT INTO students(id,roll,name,email,password_hash,created_at) VALUES(?,?,?,?,?,?)').run(id,roll,name,ix.email>=0?row[ix.email]||'':'',hashPassword(password),new Date().toISOString());if(ix.classes>=0){const enroll=studentDb.prepare('INSERT OR IGNORE INTO enrollments(student_id,class_id) VALUES(?,?)');for(const code of (row[ix.classes]||'').split(/[|;]/).map(x=>x.trim())){const c=attendanceDb.prepare('SELECT id FROM classes WHERE id=? OR code=?').get(code,code);if(c)enroll.run(id,c.id);}}added++;}return respond(res,200,{added,skipped});}
      if(req.method==='GET'&&pathname==='/api/sessions/active'){const user=requireRole(req,res,['teacher']);if(!user)return;const rows=attendanceDb.prepare('SELECT * FROM sessions WHERE teacher_id=? AND ended_at IS NULL ORDER BY started_at DESC').all(user.id).map(rotateSession);return respond(res,200,{sessions:rows.map(sessionView)});}
      if(req.method==='POST'&&pathname==='/api/sessions'){const user=requireRole(req,res,['teacher']);if(!user)return;const d=await body(req),c=attendanceDb.prepare('SELECT * FROM classes WHERE id=?').get(d.classId),duration=Math.max(15,Math.min(300,Number(d.duration)||30));if(!c)return fail(res,404,'Class not found.');const id=crypto.randomUUID(),code=String(crypto.randomInt(100000,1000000)),date=localDate(),started=new Date().toISOString();attendanceDb.prepare('INSERT INTO sessions(id,class_id,teacher_id,date,code,expires_at,refresh_seconds,started_at) VALUES(?,?,?,?,?,?,?,?)').run(id,c.id,user.id,date,code,Date.now()+duration*1000,duration,started);return respond(res,201,{session:sessionView(attendanceDb.prepare('SELECT * FROM sessions WHERE id=?').get(id)),className:c.name});}
      if(req.method==='GET'&&pathname.startsWith('/api/sessions/')){const user=requireRole(req,res,['teacher']);if(!user)return;const id=pathname.split('/').pop(),row=attendanceDb.prepare('SELECT * FROM sessions WHERE id=? AND teacher_id=?').get(id,user.id);if(!row)return fail(res,404,'Session not found.');return respond(res,200,{session:sessionView(rotateSession(row))});}
      if(req.method==='POST'&&pathname.startsWith('/api/sessions/')&&pathname.endsWith('/end')){const user=requireRole(req,res,['teacher']);if(!user)return;const id=pathname.split('/')[3],result=attendanceDb.prepare('UPDATE sessions SET ended_at=? WHERE id=? AND teacher_id=? AND ended_at IS NULL').run(new Date().toISOString(),id,user.id);if(!result.changes)return fail(res,404,'Active session not found.');return respond(res,200,{ok:true});}
      if(req.method==='GET'&&pathname==='/api/attendance'){const user=requireRole(req,res,['teacher','student']);if(!user)return;const classId=url.searchParams.get('classId')||'all';return respond(res,200,{rows:getAttendance(user,url.searchParams.get('date'),classId)});}
      if(req.method==='POST'&&pathname==='/api/checkin'){const user=requireRole(req,res,['student']);if(!user)return;const d=await body(req);if(!d.cameraVerified||!d.locationVerified)return fail(res,400,'Complete the camera and location checks first.');if(Number.isFinite(campusLat)&&Number.isFinite(campusLng)){if(!Number.isFinite(Number(d.latitude))||!Number.isFinite(Number(d.longitude)))return fail(res,400,'Allow location access and retry check-in.');if(distanceMeters(campusLat,campusLng,Number(d.latitude),Number(d.longitude))>campusRadius)return fail(res,403,'You are outside the configured classroom attendance area.');}const now=Date.now();let row=attendanceDb.prepare('SELECT * FROM sessions WHERE (code=? OR previous_code=?) AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1').get(String(d.code||''),String(d.code||''));if(!row)return fail(res,400,'No active class session has that code. Re-enter the current code shown by your teacher.');row=rotateSession(row);const valid=(d.code===row.code&&now<=row.expires_at)||(d.code===row.previous_code&&now<=row.previous_expires);if(!valid)return fail(res,400,'The QR code expired. Enter the current code shown by your teacher.');if(!studentDb.prepare('SELECT 1 FROM enrollments WHERE student_id=? AND class_id=?').get(user.id,row.class_id))return fail(res,403,'Your student account is not enrolled in this class.');try{attendanceDb.prepare('INSERT INTO attendance(id,session_id,student_id,roll,student_name,checked_at) VALUES(?,?,?,?,?,?)').run(crypto.randomUUID(),row.id,user.id,user.roll,user.name,new Date().toISOString());}catch{return fail(res,409,'Attendance is already recorded for this class period.');}return respond(res,201,{ok:true,message:'Attendance recorded.'});}
      return fail(res,404,'API route not found.');
    }catch(error){console.error('API error:',error);return fail(res,500,'The server could not complete that request.');}
  }
  const requested=pathname==='/'?'index.html':pathname.replace(/^\/+/,''),file=path.resolve(root,requested);if(!file.startsWith(root+path.sep)||file.startsWith(dataDir+path.sep)){res.writeHead(403);return res.end('Forbidden');}fs.readFile(file,(error,content)=>{if(error){res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});return res.end('Not found');}res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream','X-Content-Type-Options':'nosniff','Cache-Control':'no-cache'});res.end(content);});
});
server.on('listening',()=>{
  const address=server.address(),activePort=typeof address==='object'&&address?address.port:port;
  const activeUrl=`http://127.0.0.1:${activePort}`;
  fs.writeFileSync(serverUrlFile,activeUrl,'utf8');
  console.log(`Attendly server running at ${activeUrl} (database files: ${dataDir})`);
});
server.on('error',error=>{
  if(error.code==='EADDRINUSE'&&port!==0&&process.env.NODE_ENV!=='production'&&!process.env.PORT){
    console.log(`Port ${port} is already in use; trying another available local port.`);
    server.listen(0,host);
    return;
  }
  console.error('Attendly could not start:',error.message);
  process.exitCode=1;
});
server.listen(port,host);
process.on('exit',()=>{
  try{if(fs.readFileSync(serverUrlFile,'utf8')===`http://127.0.0.1:${server.address()?.port}`)fs.unlinkSync(serverUrlFile);}catch{}
});
