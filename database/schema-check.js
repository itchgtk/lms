/** @file Validates required schema shape and rejects superseded contracts. */
'use strict';
async function checkRequiredColumns(db, required = REQUIRED) {
 let invalid=false;
 for(const [table,cols] of required){
  const {rows}=await db.query('SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=$1',[table]);
  const found=new Set(rows.map(r=>r.column_name)); const missing=cols.filter(c=>!found.has(c));
  if(missing.length){console.error('[db] schema',table,'missing columns:',missing.join(', '));invalid=true;}
 }
 for(const [table,cols] of FORBIDDEN){
  const {rows}=await db.query('SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=$1',[table]);
  const found=new Set(rows.map(r=>r.column_name)); const present=cols.filter(c=>found.has(c));
  if(present.length){console.error('[db] schema',table,'contains forbidden legacy columns:',present.join(', '));invalid=true;}
 }
 const {rows}=await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema=current_schema() AND table_type='BASE TABLE' AND table_name = ANY($1::text[])", [FORBIDDEN_TABLES]);
 if(rows.length){console.error('[db] obsolete tables exist:',rows.map(r=>r.table_name).join(', '));invalid=true;}
 return !invalid;
}
const REQUIRED = [
  ['users', ['id', 'role', 'login', 'password_hash', 'last_name', 'first_name', 'middle_name', 'full_name', 'session_version', 'must_change_password', 'status', 'deleted_at', 'created_at']],
  ['teachers', ['user_id', 'user_role', 'max_url']],
  ['students', ['user_id', 'user_role', 'application_status', 'approved_at', 'approved_by', 'rejection_reason']],
  ['teacher_profiles', ['teacher_id', 'yandex_id', 'yandex_access_token_encrypted', 'yandex_refresh_token_encrypted', 'telemost_access_token_encrypted', 'telemost_refresh_token_encrypted', 'telemost_token_expires_at']],
  ['student_profiles', ['student_id', 'activation_code_hash', 'activation_attempts', 'activation_locked_until']],
  ['groups', ['id', 'name', 'status', 'deleted_at', 'created_at']],
  ['subjects', ['id', 'title', 'created_by', 'status', 'deleted_at']],
   ['teacher_groups', ['id', 'teacher_id', 'subject_id', 'group_id', 'deleted_at']],
   ['assignments', ['id', 'subject_id', 'created_by', 'title', 'max_submissions', 'deleted_at']],
   ['quizzes', ['id', 'subject_id', 'pass_percent', 'max_attempts', 'time_limit_minutes']],
   ['quiz_questions', ['id', 'quiz_id', 'question_type', 'points', 'position']],
   ['quiz_options', ['id', 'question_id', 'is_correct', 'position']],
   ['topics', ['id', 'subject_id', 'assignment_id', 'quiz_id', 'position', 'deleted_at']],
   ['topic_links', ['topic_id', 'link_type', 'url']],
   ['submissions', ['id', 'assignment_id', 'student_id', 'attempt_number', 'ai_flag', 'deleted_at']],
   ['quiz_attempts', ['id', 'quiz_id', 'student_id', 'attempt_number', 'question_order', 'option_orders']],
  ['quiz_answers', ['attempt_id', 'question_id', 'selected_options', 'score']],
  ['quiz_attempt_reads', ['attempt_id', 'user_id', 'is_read', 'read_at']],
  ['submission_status_reads', ['submission_id', 'user_id', 'visible_status', 'read_at']],
  ['conversations', ['id', 'kind', 'subject_id', 'group_id', 'submission_id', 'user_id']],
  ['messages', ['id', 'author_id', 'author_name_snapshot', 'conversation_id', 'reply_to_id', 'deleted_at']],
  ['conversation_reads', ['conversation_id', 'user_id', 'last_read_at']],
  ['conversation_participants', ['conversation_id', 'user_id', 'joined_at', 'left_at']],
  ['announcements', ['id', 'subject_id', 'group_id', 'author_id', 'pinned', 'deleted_at']],
  ['announcement_reads', ['announcement_id', 'user_id', 'read_at']],
   ['conferences', ['id', 'teacher_group_id', 'group_id', 'created_by', 'meeting_id', 'join_url', 'status', 'broadcast_enabled', 'live_stream_watch_url', 'updated_at', 'deleted_at']],
  ['folders', ['id', 'subject_id', 'group_id', 'user_id', 'parent_id', 'is_system']],
  ['files', ['id', 'subject_id', 'group_id', 'user_id', 'folder_id', 'storage_key', 'original_name', 'size_bytes', 'mime_type', 'uploaded_by']],
  ['topic_files', ['topic_id', 'file_id', 'position']],
  ['assignment_files', ['assignment_id', 'file_id', 'position']],
  ['submission_files', ['submission_id', 'file_id', 'position']],
  ['announcement_files', ['announcement_id', 'file_id', 'position']],
  ['message_files', ['message_id', 'file_id', 'position']],
  ['quiz_question_files', ['question_id', 'file_id', 'position']],
  ['quiz_option_files', ['option_id', 'file_id', 'position']],
  ['app_settings', ['key', 'value', 'updated_at']],
  ['rate_limits', ['key', 'counter', 'window_started_at', 'last_attempt_at']],
  ['audit_log', ['id', 'actor_type', 'action', 'created_at']],
  ['slow_log', ['id', 'method', 'path', 'status', 'duration_ms', 'created_at']],
  ['feedback', ['id', 'text', 'created_at']],
  ['sessions', ['sid', 'sess', 'expire']],
  ['outbox_events', ['id', 'event_type', 'payload', 'created_at', 'processed_at']],
];
const FORBIDDEN = [
  ['users', ['login_name', 'name', 'application_status', 'approved_at', 'approved_by', 'rejection_reason', 'group_id', 'activation_code', 'activation_code_hash']],
  ['teachers', ['id', 'login', 'password_hash', 'name']],
   ['students', ['id', 'login', 'password_hash', 'activation_code', 'activation_code_hash', 'activation_attempts', 'activation_locked_until', 'name', 'status']],
  ['teacher_profiles', ['login', 'yandex_access_token', 'yandex_refresh_token', 'telemost_oauth_token', 'telemost_refresh_token']],
  ['subjects', ['teacher_id']],
  ['assignments', ['teacher_id']],
  ['topics', ['content_url', 'assignment_url', 'content_file_id']],
   ['submissions', ['teacher_id', 'group_id', 'membership_id', 'teaching_period_id', 'ai_flag_read_by_student']],
   ['quiz_attempts', ['membership_id', 'teaching_period_id']],
   ['conferences', ['teaching_period_id']],
  ['messages', ['is_read', 'sender_id', 'sender_type', 'sender_name']],
  ['files', ['owner_kind', 'owner_id', 'antivirus_status']],
  ['conversations', ['unread_count']],
];
const FORBIDDEN_TABLES = [
  'admins', 'teaching_periods', 'student_memberships', 'subject_groups', 'subject_groups_history',
  'group_threads', 'group_messages', 'group_thread_reads', 'support_threads', 'support_messages',
  'group_announcements', 'group_announcement_reads', 'attachments',
  'teacher_folders', 'student_folders', 'subject_folders',
];
module.exports={checkRequiredColumns,REQUIRED,FORBIDDEN,FORBIDDEN_TABLES};
