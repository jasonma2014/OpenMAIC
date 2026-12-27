# U03 旧库迁移演练与回滚方案

2026-12-27 · 关联 [主清单 U03](./university-platform-roadmap.md#u03-高校组织课程与教师权限模型)

## 范围

针对升级前已有 `saas_lessons`、`saas_course_codes`，但还没有课程、章节、课程团队、开课、选课与 `saas_course_versions` 的旧数据库。`ensureSaasSchema` 中的确定性映射会把每条旧 lesson 映射为一门课程、一个章节和一个开课，并保留原 `stage_id`、写入课程团队和课程码归属。

## 上线前备份

```sh
pg_dump --no-owner --no-acl --format=plain \
  --file=pre-u03-$(date +%Y%m%d%H%M%S).sql "$DATABASE_URL"
```

备份文件保存在受控位置，核对非空后再执行迁移。迁移期间停止写入流量或进入维护窗口，避免备份后继续产生旧结构数据。

## 迁移与校验

```sh
DATABASE_URL=... pnpm db:init --environment dev   # 或 prod，先过目标校验
```

迁移后只读核对（把 `stage-legacy` 换成实际旧课时 ID）：

```sql
SELECT stage_id, course_id, chapter_id, offering_id
  FROM saas_lessons WHERE stage_id = 'stage-legacy';
SELECT id, title FROM saas_courses
  WHERE id = 'c_' || md5('stage-legacy');
SELECT code, offering_id FROM saas_course_codes
  WHERE stage_id = 'stage-legacy';
SELECT to_regclass('public.saas_course_versions');
```

验收点：

- `saas_lessons.course_id/chapter_id/offering_id` 已填写，原 `stage_id` 与文档数据不变。
- `saas_courses.id = 'c_' || md5(stage_id)`，`saas_course_chapters.id = 'ch_' || md5(stage_id)`，`saas_offerings.id = 'of_' || md5(stage_id)`。
- `saas_course_team` 中创建者为 `owner`，课程码 `offering_id` 指向对应开课。
- 再次执行 `ensureSaasSchema` 不新增重复课程/章节/开课，映射幂等。
- 旧课程可在授权入口被原教师访问；迁移后的课程可直接保存课程版本快照。

## 回滚方案

优先使用迁移前备份做整库恢复，而不是逆向删列：

1. 停止应用与后台生成执行器的写入流量，记录停机时间点；如迁移后已有新业务写入，先单独导出或确认可丢弃（整库恢复会丢失迁移后的新写入）。
2. 重建空数据库或确认目标库（`DROP SCHEMA public CASCADE; CREATE SCHEMA public;` 仅用于演练/空库，生产应先备份当前库）。
3. 在维护窗口内恢复备份：
   ```sh
   psql --dbname "$DATABASE_URL" --file=pre-u03-<timestamp>.sql
   ```
4. 校验旧结构、原课程码和旧 lesson 行存在（`saas_lessons` 无 `course_id` 列，`saas_courses` 不存在），启动旧版本应用并核对登录/打开旧课程。
5. 如需在保留新数据的前提下回退应用而不是整库回滚：旧应用会忽略新增的 `saas_courses` 等表与可空列，但新版本写入的课程版本/课程映射不会被旧应用识别；须在变更单中明确评估，不能用“删表”掩盖已产生的新数据。

## 2026-12-27 演练记录

- 环境：本机 PostgreSQL 18 临时数据库（建库→导入旧结构夹具与旧 lesson/课程码→`pg_dump` 备份→执行实际 `ensureSaasSchema`→校验映射→`DROP SCHEMA`→`psql` 恢复备份→校验旧结构）。
- 结果：备份 10,771 字节；映射为 `c_f0c9b605f3cbad3ca5946ccb5f74d268` / `ch_...` / `of_...`，课程码 `offering_id` 同步回填，`saas_course_versions` 表创建成功；恢复后 `saas_lessons` 仅保留原 6 列、`saas_courses` 不存在、旧 lesson 行保留，回滚校验通过。临时库已删除。
- 自动化回归：`tests/saas/legacy-migration.test.ts` 在 PGlite 旧结构夹具上验证迁移、幂等重跑与迁移后创建版本快照；`tests/saas/course-versions.test.ts` 覆盖版本快照不可变、顺序递增与单已发布版本切换。
- 限制：尚未在真实生产的 Neon 旧库副本上执行；演练未包含并发写入与长时间停机的业务切换审批。
