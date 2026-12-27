'use strict';
/** @module database/schema-triggers */
module.exports = `
CREATE OR REPLACE FUNCTION validate_submission_attempt_limit() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE assignment_subject INTEGER; attempt_limit INTEGER; submission_subject INTEGER;
BEGIN
 SELECT subject_id,max_submissions INTO assignment_subject,attempt_limit FROM assignments WHERE id=NEW.assignment_id;
 SELECT subject_id INTO submission_subject FROM assignments WHERE id=NEW.assignment_id;
 IF NEW.attempt_number>attempt_limit THEN RAISE EXCEPTION 'submission attempt limit exceeded' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER submissions_attempt_guard BEFORE INSERT OR UPDATE OF assignment_id,attempt_number ON submissions FOR EACH ROW EXECUTE FUNCTION validate_submission_attempt_limit();
CREATE OR REPLACE FUNCTION validate_quiz_attempt_limit() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE quiz_subject INTEGER; attempt_limit INTEGER;
BEGIN
 SELECT subject_id,max_attempts INTO quiz_subject,attempt_limit FROM quizzes WHERE id=NEW.quiz_id;
 IF NEW.attempt_number>attempt_limit THEN RAISE EXCEPTION 'quiz attempt limit exceeded' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER quiz_attempt_guard BEFORE INSERT OR UPDATE OF quiz_id,attempt_number ON quiz_attempts FOR EACH ROW EXECUTE FUNCTION validate_quiz_attempt_limit();
CREATE OR REPLACE FUNCTION validate_folder_parent_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE parent_subject INTEGER; parent_group INTEGER; parent_user INTEGER;
BEGIN
 IF NEW.parent_id IS NULL THEN RETURN NEW; END IF;
 SELECT subject_id,group_id,user_id INTO parent_subject,parent_group,parent_user FROM folders WHERE id=NEW.parent_id;
 IF (parent_subject,parent_group,parent_user) IS DISTINCT FROM (NEW.subject_id,NEW.group_id,NEW.user_id) THEN
  RAISE EXCEPTION 'parent folder and child folder owners must match' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER folders_parent_owner_guard BEFORE INSERT OR UPDATE OF parent_id,subject_id,group_id,user_id ON folders FOR EACH ROW EXECUTE FUNCTION validate_folder_parent_owner();
CREATE OR REPLACE FUNCTION validate_file_folder_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE fs INTEGER; fg INTEGER; fu INTEGER; ds INTEGER; dg INTEGER; du INTEGER;
BEGIN
 IF NEW.folder_id IS NULL THEN RETURN NEW; END IF;
 SELECT subject_id,group_id,user_id INTO fs,fg,fu FROM folders WHERE id=NEW.folder_id;
 IF (fs,fg,fu) IS DISTINCT FROM (NEW.subject_id,NEW.group_id,NEW.user_id) THEN
  RAISE EXCEPTION 'file and folder owners must match' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER files_folder_owner_guard BEFORE INSERT OR UPDATE OF folder_id,subject_id,group_id,user_id ON files FOR EACH ROW EXECUTE FUNCTION validate_file_folder_owner();
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$ BEGIN NEW.updated_at=CURRENT_TIMESTAMP; RETURN NEW; END $$;
CREATE TRIGGER conferences_updated_at BEFORE UPDATE ON conferences FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE FUNCTION notify_outbox_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$ BEGIN PERFORM pg_notify('outbox_events',NEW.id::text); RETURN NULL; END $$;
CREATE TRIGGER outbox_notify AFTER INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION notify_outbox_event();
CREATE OR REPLACE FUNCTION notify_counters_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE payload JSONB;
BEGIN
 IF TG_TABLE_NAME='messages' THEN
  payload:=jsonb_build_object('event','message','conversation_id',NEW.conversation_id);
 ELSIF TG_TABLE_NAME='submissions' THEN
  payload:=jsonb_build_object('event','submission','submission_id',NEW.id);
 ELSIF TG_TABLE_NAME='quiz_attempts' THEN
  payload:=jsonb_build_object('event','quiz_attempt','attempt_id',NEW.id);
 ELSIF TG_TABLE_NAME='announcements' THEN
  payload:=jsonb_build_object('event','announcement','announcement_id',NEW.id);
 ELSIF TG_TABLE_NAME='students' THEN
  payload:=jsonb_build_object('event','pending_student','user_id',NEW.user_id);
 ELSIF TG_TABLE_NAME='users' THEN
  payload:=jsonb_build_object('event','pending_student','user_id',NEW.id);
 ELSIF TG_TABLE_NAME='submission_status_reads' OR TG_TABLE_NAME='quiz_attempt_reads'
   OR TG_TABLE_NAME='conversation_reads' OR TG_TABLE_NAME='announcement_reads' THEN
  payload:=jsonb_build_object('event','user_refresh','user_id',NEW.user_id);
 END IF;
 IF payload IS NOT NULL THEN PERFORM pg_notify('counters_update',payload::text); END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER messages_counters_notify AFTER INSERT OR UPDATE OF deleted_at ON messages FOR EACH ROW EXECUTE FUNCTION notify_counters_update();
CREATE TRIGGER submissions_counters_notify AFTER INSERT OR UPDATE OF status,deleted_at ON submissions FOR EACH ROW EXECUTE FUNCTION notify_counters_update();
CREATE TRIGGER quiz_attempts_counters_notify AFTER INSERT OR UPDATE OF status ON quiz_attempts FOR EACH ROW EXECUTE FUNCTION notify_counters_update();
CREATE TRIGGER announcements_counters_notify AFTER INSERT OR UPDATE OF status,deleted_at ON announcements FOR EACH ROW EXECUTE FUNCTION notify_counters_update();
CREATE TRIGGER students_counters_notify AFTER INSERT OR UPDATE OF application_status,approved_at ON students FOR EACH ROW EXECUTE FUNCTION notify_counters_update();
CREATE TRIGGER users_counters_notify AFTER UPDATE OF deleted_at ON users FOR EACH ROW EXECUTE FUNCTION notify_counters_update();
CREATE TRIGGER submission_status_reads_counters_notify AFTER INSERT OR UPDATE ON submission_status_reads FOR EACH ROW EXECUTE FUNCTION notify_counters_update();
CREATE TRIGGER quiz_attempt_reads_counters_notify AFTER INSERT OR UPDATE ON quiz_attempt_reads FOR EACH ROW EXECUTE FUNCTION notify_counters_update();
CREATE TRIGGER conversation_reads_counters_notify AFTER INSERT OR UPDATE ON conversation_reads FOR EACH ROW EXECUTE FUNCTION notify_counters_update();
CREATE TRIGGER announcement_reads_counters_notify AFTER INSERT OR UPDATE ON announcement_reads FOR EACH ROW EXECUTE FUNCTION notify_counters_update();

CREATE OR REPLACE FUNCTION get_user_counters(p_user_id INTEGER,p_role TEXT)
RETURNS TABLE(inbox_count BIGINT,support_unread_count BIGINT,group_chat_unread BIGINT,announcements_unread BIGINT,pending_approvals BIGINT)
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT
 CASE WHEN p_role='student' THEN
   (SELECT count(*) FROM submissions sub JOIN assignments a ON a.id=sub.assignment_id
    JOIN subjects s ON s.id=a.subject_id
    WHERE s.created_by=p_user_id AND sub.deleted_at IS NULL AND (
      (sub.status IN ('accepted','rejected') AND NOT EXISTS(
        SELECT 1 FROM submission_status_reads r WHERE r.submission_id=sub.id AND r.user_id=p_user_id AND r.visible_status=sub.status))
      OR EXISTS(
        SELECT 1 FROM conversations c JOIN messages m ON m.conversation_id=c.id
        JOIN users author ON author.id=m.author_id
        LEFT JOIN conversation_reads cr ON cr.conversation_id=c.id AND cr.user_id=p_user_id
        WHERE c.kind='submission' AND c.submission_id=sub.id AND author.role='teacher'
          AND m.deleted_at IS NULL AND (cr.last_read_at IS NULL OR m.created_at>cr.last_read_at)))
   )+(SELECT count(*) FROM quiz_attempts qa JOIN quizzes q ON q.id=qa.quiz_id
     JOIN subjects s ON s.id=q.subject_id
     WHERE s.created_by=p_user_id AND qa.status<>'in_progress'
       AND NOT EXISTS(SELECT 1 FROM quiz_attempt_reads r WHERE r.attempt_id=qa.id AND r.user_id=p_user_id AND r.is_read))
 WHEN p_role='teacher' THEN
   (SELECT count(*) FROM submissions sub JOIN assignments a ON a.id=sub.assignment_id
    WHERE a.created_by=p_user_id AND sub.deleted_at IS NULL AND (
      (sub.status='pending' AND NOT EXISTS(
        SELECT 1 FROM submission_status_reads r WHERE r.submission_id=sub.id AND r.user_id=p_user_id AND r.visible_status='pending'))
      OR EXISTS(
        SELECT 1 FROM conversations c JOIN messages m ON m.conversation_id=c.id
        JOIN users author ON author.id=m.author_id
        LEFT JOIN conversation_reads cr ON cr.conversation_id=c.id AND cr.user_id=p_user_id
        WHERE c.kind='submission' AND c.submission_id=sub.id AND author.role='student'
          AND m.deleted_at IS NULL AND (cr.last_read_at IS NULL OR m.created_at>cr.last_read_at))))
 ELSE 0 END::bigint,
 CASE WHEN p_role IN ('student','teacher') THEN
   (SELECT count(*) FROM messages m JOIN conversations c ON c.id=m.conversation_id
    JOIN users author ON author.id=m.author_id
    LEFT JOIN conversation_reads cr ON cr.conversation_id=c.id AND cr.user_id=p_user_id
    WHERE c.kind='support' AND c.user_id=p_user_id AND author.role='admin' AND m.deleted_at IS NULL
      AND (cr.last_read_at IS NULL OR m.created_at>cr.last_read_at))
 WHEN p_role='admin' THEN
   (SELECT count(DISTINCT c.id) FROM messages m JOIN conversations c ON c.id=m.conversation_id
    JOIN users author ON author.id=m.author_id
    LEFT JOIN conversation_reads cr ON cr.conversation_id=c.id AND cr.user_id=p_user_id
    WHERE c.kind='support' AND author.role<>'admin' AND m.deleted_at IS NULL
      AND (cr.last_read_at IS NULL OR m.created_at>cr.last_read_at))
 ELSE 0 END::bigint,
 CASE WHEN p_role='student' THEN
   (SELECT count(*) FROM messages m JOIN conversations c ON c.id=m.conversation_id
    LEFT JOIN conversation_reads cr ON cr.conversation_id=c.id AND cr.user_id=p_user_id
    WHERE c.kind='group' AND m.deleted_at IS NULL AND m.author_id<>p_user_id
      AND EXISTS(SELECT 1 FROM students st WHERE st.user_id=p_user_id AND st.group_id=c.group_id)
      AND (cr.last_read_at IS NULL OR m.created_at>cr.last_read_at))
 WHEN p_role='teacher' THEN
   (SELECT count(*) FROM messages m JOIN conversations c ON c.id=m.conversation_id
    LEFT JOIN conversation_reads cr ON cr.conversation_id=c.id AND cr.user_id=p_user_id
    WHERE c.kind='group' AND m.deleted_at IS NULL AND m.author_id<>p_user_id
      AND EXISTS(SELECT 1 FROM teacher_groups tg JOIN groups g ON g.id=tg.group_id WHERE tg.teacher_id=p_user_id AND g.id=c.group_id)
      AND (cr.last_read_at IS NULL OR m.created_at>cr.last_read_at))
 ELSE 0 END::bigint,
 CASE WHEN p_role='student' THEN
   (SELECT count(*) FROM announcements a JOIN students st ON st.user_id=p_user_id
    WHERE a.status='active' AND a.deleted_at IS NULL AND st.group_id IS NOT NULL
      AND (a.group_id=st.group_id OR EXISTS(SELECT 1 FROM subjects s JOIN assignments an ON an.subject_id=s.id WHERE an.subject_id=a.subject_id AND s.created_by=p_user_id))
      AND NOT EXISTS(SELECT 1 FROM announcement_reads r WHERE r.announcement_id=a.id AND r.user_id=p_user_id))
 ELSE 0 END::bigint,
 CASE WHEN p_role='admin' THEN (SELECT count(*) FROM users u JOIN students st ON st.user_id=u.id WHERE st.application_status IN ('pre_registered','pending') AND u.deleted_at IS NULL) ELSE 0 END::bigint;
$$;

CREATE OR REPLACE FUNCTION validate_quiz_answer_question() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE attempt_quiz INTEGER; question_quiz INTEGER;
BEGIN
 SELECT quiz_id INTO attempt_quiz FROM quiz_attempts WHERE id=NEW.attempt_id;
 SELECT quiz_id INTO question_quiz FROM quiz_questions WHERE id=NEW.question_id;
 IF attempt_quiz IS DISTINCT FROM question_quiz THEN RAISE EXCEPTION 'answer question must belong to attempt quiz' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER quiz_answers_question_guard BEFORE INSERT OR UPDATE OF attempt_id,question_id ON quiz_answers FOR EACH ROW EXECUTE FUNCTION validate_quiz_answer_question();
`;
