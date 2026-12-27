/** @file Idempotently seeds demo identities and content. */
'use strict';
const bcrypt=require('bcryptjs');
const {DEMO_GROUPS,DEMO_USERS}=require('../config/demo-users');
async function seedDemo(db){
 await db.transaction(async client=>{
  await client.query("SELECT pg_advisory_xact_lock(hashtext('lms.demo-seed'))");
  await client.query(
   "INSERT INTO groups(name,status) SELECT name,'active' FROM unnest($1::text[]) AS input(name) ON CONFLICT (lower(trim(name))) WHERE deleted_at IS NULL DO NOTHING",
   [DEMO_GROUPS]
  );
  const groupRows=await client.query('SELECT id,name FROM groups WHERE name=ANY($1::text[]) AND deleted_at IS NULL',[DEMO_GROUPS]);
  const groups=new Map(groupRows.rows.map((row)=>[row.name,Number(row.id)]));

  const logins=DEMO_USERS.map((user)=>String(user.login).trim());
  const hashes=await Promise.all(DEMO_USERS.map((user)=>bcrypt.hash(user.password,10)));
  await client.query(
   `INSERT INTO users(role,login,password_hash,last_name,first_name,middle_name,status)
    SELECT role,login,password_hash,last_name,first_name,middle_name,'active'
    FROM unnest($1::text[],$2::text[],$3::text[],$4::text[],$5::text[],$6::text[]) AS input(role,login,password_hash,last_name,first_name,middle_name)
    ON CONFLICT (lower(login)) WHERE deleted_at IS NULL DO NOTHING`,
   [DEMO_USERS.map((user)=>user.role),logins,hashes,DEMO_USERS.map((user)=>user.last_name||''),DEMO_USERS.map((user)=>user.first_name||''),DEMO_USERS.map((user)=>user.middle_name||'')]
  );
  const userRows=await client.query('SELECT id,role,login FROM users WHERE lower(login)=ANY($1::text[]) AND deleted_at IS NULL', [logins.map((login)=>login.toLowerCase())]);
  const userByLogin=new Map(userRows.rows.map((row)=>[row.login.toLowerCase(),{id:Number(row.id),role:row.role}]));
  const identities=new Map();
  const teacherIds=[];
  const studentIds=[];
  const studentGroupIds=[];
  for(const data of DEMO_USERS){
   const login=String(data.login).trim();
   const user=userByLogin.get(login.toLowerCase());
   if(!user||user.role!==data.role)throw new Error('Demo login is already used by another role: '+login);
   identities.set(login,{id:user.id,data});
   if(data.role==='teacher')teacherIds.push(user.id);
   else if(data.role==='student'){
    const groupId=groups.get(data.group);
    if(!groupId)throw new Error('Missing demo group for '+login);
    studentIds.push(user.id);
    studentGroupIds.push(groupId);
    identities.set(login,{id:user.id,data,groupId});
   }
  }
  await client.query('INSERT INTO teachers(user_id) SELECT unnest($1::integer[]) ON CONFLICT(user_id) DO NOTHING',[teacherIds]);
  await client.query('INSERT INTO teacher_profiles(teacher_id) SELECT unnest($1::integer[]) ON CONFLICT(teacher_id) DO NOTHING',[teacherIds]);
  await client.query(
   `INSERT INTO students(user_id,application_status,approved_at,group_id)
    SELECT user_id,'approved',CURRENT_TIMESTAMP,group_id FROM unnest($1::integer[],$2::integer[]) AS seed(user_id,group_id)
    ON CONFLICT(user_id) DO UPDATE SET application_status='approved',approved_at=COALESCE(students.approved_at,CURRENT_TIMESTAMP),rejection_reason=NULL`,
   [studentIds,studentGroupIds]
  );
  await client.query('INSERT INTO student_profiles(student_id) SELECT unnest($1::integer[]) ON CONFLICT(student_id) DO NOTHING',[studentIds]);

  const teacherContent=new Map();
  for(const {id,data} of identities.values()){
   if(data.role!=='teacher'||!data.subject)continue;
   let r=await client.query('SELECT id FROM subjects WHERE created_by=$1 AND title=$2 AND deleted_at IS NULL LIMIT 1',[id,data.subject.title]);
   let subjectId;
   if(r.rows[0])subjectId=Number(r.rows[0].id);
   else {r=await client.query("INSERT INTO subjects(created_by,title,description,status) VALUES($1,$2,$3,'active') RETURNING id",[id,data.subject.title,data.subject.description||null]);subjectId=Number(r.rows[0].id);}

   const assignmentTitle='[Демо] Практическое задание';
   r=await client.query('SELECT id FROM assignments WHERE subject_id=$1 AND created_by=$2 AND title=$3 AND deleted_at IS NULL LIMIT 1',[subjectId,id,assignmentTitle]);
   let assignmentId;
   if(r.rows[0])assignmentId=Number(r.rows[0].id);
   else {r=await client.query("INSERT INTO assignments(subject_id,created_by,title,description,status) VALUES($1,$2,$3,$4,'active') RETURNING id",[subjectId,id,assignmentTitle,'Выполните демонстрационное задание.']);assignmentId=Number(r.rows[0].id);}

   const topicTitle='[Демо] Учебный материал';
   r=await client.query('SELECT id FROM topics WHERE subject_id=$1 AND title=$2 AND deleted_at IS NULL LIMIT 1',[subjectId,topicTitle]);
   if(!r.rows[0]){
    const position=Number((await client.query('SELECT COALESCE(MAX(position),0)+1 AS position FROM topics WHERE subject_id=$1 AND deleted_at IS NULL',[subjectId])).rows[0].position);
    await client.query("INSERT INTO topics(subject_id,assignment_id,title,description,position,status,published_at) VALUES($1,NULL,$2,$3,$4,'published',CURRENT_TIMESTAMP)",[subjectId,topicTitle,data.subject.description||null,position]);
   }
   const assignmentTopicTitle='[Демо] Задание к материалу';
   r=await client.query('SELECT id FROM topics WHERE subject_id=$1 AND title=$2 AND deleted_at IS NULL LIMIT 1',[subjectId,assignmentTopicTitle]);
   if(!r.rows[0]){
    const position=Number((await client.query('SELECT COALESCE(MAX(position),0)+1 AS position FROM topics WHERE subject_id=$1 AND deleted_at IS NULL',[subjectId])).rows[0].position);
    await client.query("INSERT INTO topics(subject_id,assignment_id,title,position,status,published_at) VALUES($1,$2,$3,$4,'published',CURRENT_TIMESTAMP)",[subjectId,assignmentId,assignmentTopicTitle,position]);
   }

   const groupIds=[];
   for(const name of data.teacher_groups||[]){
    const groupId=groups.get(name);
    if(!groupId)throw new Error('Missing demo group for '+data.login+': '+name);
    groupIds.push(groupId);
    await client.query('INSERT INTO teacher_groups(teacher_id,group_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[id,groupId]);
    let conversation=await client.query("SELECT id FROM conversations WHERE kind='group' AND group_id=$1",[groupId]);
    if(!conversation.rows[0])conversation=await client.query("INSERT INTO conversations(kind,group_id) VALUES('group',$1) RETURNING id",[groupId]);
    const groupMessage='Добро пожаловать в демонстрационный курс.';
    const authorName=(await client.query('SELECT full_name FROM users WHERE id=$1',[id])).rows[0].full_name;
    await client.query(
     `INSERT INTO messages(conversation_id,author_id,author_name_snapshot,text)
      SELECT $1,$2,$3,$4 WHERE NOT EXISTS(SELECT 1 FROM messages WHERE conversation_id=$1 AND author_id=$2 AND text=$4 AND deleted_at IS NULL)`,
     [conversation.rows[0].id,id,authorName,groupMessage]
    );
    const announcementTitle='[Демо] Начало занятий';
    const announcement=await client.query('SELECT id FROM announcements WHERE group_id=$1 AND author_id=$2 AND title=$3 AND deleted_at IS NULL',[groupId,id,announcementTitle]);
    if(!announcement.rows[0])await client.query("INSERT INTO announcements(group_id,author_id,title,content,status) VALUES($1,$2,$3,$4,'active')",[groupId,id,announcementTitle,'Материалы курса и практическое задание доступны в демонстрационном разделе.']);
   }
   teacherContent.set(id,{subjectId,assignmentId,groupIds});
  }

  for(const {id:dataId,data:studentData,groupId} of identities.values()){
   if(studentData.role!=='student')continue;
   for(const [teacherId,{subjectId,assignmentId,groupIds}] of teacherContent){
    if(!groupIds.includes(groupId))continue;
    const exists=await client.query('SELECT id FROM submissions WHERE assignment_id=$1 AND attempt_number=1',[assignmentId]);
    if(!exists.rows[0])await client.query("INSERT INTO submissions(assignment_id,student_id,attempt_number,topic,status) VALUES($1,$2,1,'Демонстрационная работа','pending')",[assignmentId, dataId]);
   }
  }
 });
}

/**
 * Удаляет демо-данные, созданные seedDemo.
 * Порядок DELETE важен для соблюдения FK-ограничений.
 */
async function deleteDemo(db) {
 await db.transaction(async (client) => {
  const logins = DEMO_USERS.map((user) => String(user.login).trim().toLowerCase());
  const users = await client.query(
   'SELECT id FROM users WHERE lower(login)=ANY($1::text[]) AND deleted_at IS NULL',
   [logins]
  );
  const userIds = users.rows.map((r) => Number(r.id));
  if (userIds.length === 0) return;

  // Подчинённые таблицы
  await client.query('DELETE FROM quiz_answers WHERE attempt_id IN (SELECT id FROM quiz_attempts)', [userIds]);
  await client.query('DELETE FROM quiz_attempt_reads WHERE attempt_id IN (SELECT id FROM quiz_attempts)', [userIds]);
  await client.query('DELETE FROM quiz_attempts WHERE quiz_id IN (SELECT id FROM quizzes WHERE subject_id IN (SELECT id FROM subjects WHERE created_by=ANY($1)))', [userIds]);
  await client.query('DELETE FROM submission_status_reads WHERE submission_id IN (SELECT id FROM submissions WHERE assignment_id IN (SELECT id FROM assignments WHERE created_by=ANY($1)))', [userIds]);
  await client.query('DELETE FROM submissions WHERE assignment_id IN (SELECT id FROM assignments WHERE created_by=ANY($1))', [userIds]);
  await client.query('DELETE FROM messages WHERE author_id=ANY($1)', [userIds]);
  await client.query('DELETE FROM announcements WHERE author_id=ANY($1)', [userIds]);
  await client.query('DELETE FROM announcement_reads WHERE announcement_id IN (SELECT id FROM announcements WHERE author_id=ANY($1))', [userIds]);
  await client.query('DELETE FROM announcement_files WHERE announcement_id IN (SELECT id FROM announcements WHERE author_id=ANY($1))', [userIds]);
  await client.query('DELETE FROM topics WHERE subject_id IN (SELECT id FROM subjects WHERE created_by=ANY($1))', [userIds]);
  await client.query('DELETE FROM assignment_files WHERE assignment_id IN (SELECT id FROM assignments WHERE created_by=ANY($1))', [userIds]);
  await client.query('DELETE FROM assignments WHERE created_by=ANY($1)', [userIds]);
  await client.query('DELETE FROM subjects WHERE created_by=ANY($1)', [userIds]);
  await client.query('DELETE FROM conversations WHERE kind=$1 AND group_id IN (SELECT id FROM groups WHERE name=ANY($2))', ['group', DEMO_GROUPS]);
  await client.query('DELETE FROM teacher_groups WHERE teacher_id=ANY($1)', [userIds]);
  await client.query('DELETE FROM students WHERE user_id=ANY($1)', [userIds]);
  await client.query('DELETE FROM student_profiles WHERE student_id IN (SELECT student_id FROM students WHERE user_id=ANY($1))', [userIds]);
  await client.query('DELETE FROM teachers WHERE user_id=ANY($1)', [userIds]);
  await client.query('DELETE FROM teacher_profiles WHERE teacher_id IN (SELECT teacher_id FROM teachers WHERE user_id=ANY($1))', [userIds]);
  await client.query("DELETE FROM users WHERE lower(login)=ANY($1::text[])", [logins]);
  await client.query("DELETE FROM groups WHERE name=ANY($1::text[]) AND deleted_at IS NULL", [DEMO_GROUPS]);
 });
}

module.exports = { seedDemo, deleteDemo };
