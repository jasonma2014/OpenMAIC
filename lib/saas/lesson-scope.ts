// Parameter order: school, current user. Reused by library, activity and jobs.
export const lessonScope = `
  JOIN saas_class_groups g ON g.id = l.class_group_id AND g.org_id = l.org_id
  JOIN saas_memberships mem ON mem.org_id = l.org_id AND mem.user_id = $2
     AND mem.role IN ('org_admin','teacher')
  LEFT JOIN saas_course_team team ON team.course_id = l.course_id AND team.user_id = $2`;
export const visibleLesson = `l.org_id = $1 AND (mem.role='org_admin' OR team.role IS NOT NULL
  OR (l.course_id IS NULL AND g.admin_user_id=$2))`;

export const editable = `(mem.role='org_admin' OR team.role IN ('owner','teacher')
  OR (l.course_id IS NULL AND g.admin_user_id=$2))`;
