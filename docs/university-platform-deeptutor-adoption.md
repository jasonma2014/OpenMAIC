# DeepTutor 调研与知序后续改造建议

日期：2026-12-01
对应任务：U04、U05、U06、U07、U08、U15、U17。任务状态和交付证据统一维护在[高校改造主清单](university-platform-roadmap.md)，既有采购范围和估时见[实施计划](university-platform-plan.md)。

调研基线为 DeepTutor 固定提交 [122cd98](https://github.com/HKUDS/DeepTutor/tree/122cd9846e692fe8e5637815a626e906d4f7dc9c)。以下区分上游源码中的行为与知序拟增加的功能。文中标为“新增”的路径是建议落点。

| 处理顺序 | 建议纳入的能力 | 依赖与范围 |
| --- | --- | --- |
| 优先 | U04 持久化索引、版本发布、原文定位与中文检索基准 | 复用 U03 课程权限和现有解析链。按文件续跑可在首个发布闭环后补齐 |
| 优先 | U05 有出处的问答、资料查找、证据不足提示和回归评测 | 依赖 U04 可查询的资料与定位。先走教师预览链路 |
| 接入现有任务 | U06 图谱节点回到可核验的原文 | 依赖 U04 引用解析；与当前图谱编辑工作并行，不阻断其他图谱子项 |
| 接入现有任务 | U07 资料出题草稿、题源和题目版本、历史评分复核 | 题库实体和审核可先做。资料出题依赖 U04，正式学生作答依赖 U16 |
| 接入现有任务 | U08 课程修改预览与审阅后发布 | 依赖 U03 授权和 U08 课程版本，先覆盖 AI 修改提案 |
| 后续 | U15 单篇文献阅读、划词问答和引用 | 复用 U04/U05 的资料、权限和引用，中文与英文论文各取一份验证 |
| 后续 | U17 错题收藏、知识点自测与推荐 | 依赖 U06 已审核知识点、U07 已审核题目和 U16 正式作答 |

## U04 · 课程资料与可发布的索引

DeepTutor 的 LlamaIndex 按 embedding 签名选择版本，构建写入候选目录，验证后发布。续跑校验源文件集合和摘要，以及 embedding 签名。其旧根目录索引存在兼容回退。知序采用 PostgreSQL 数据库中的课程索引指针，并用现有资料版本和来源字段关联检索证据。[版本选择源码](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/services/rag/index_versioning.py#L309-L428) · [发布校验](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/services/rag/pipelines/llamaindex/pipeline.py#L570-L597) · [续跑条件](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/services/rag/pipelines/llamaindex/storage.py#L109-L161)

- **资料登记与解析。** 在 `lib/saas/schema.ts` 增加课程资料、资料版本、索引构建与运行记录。新增 `lib/saas/course-resources.ts` 处理入库、替换、移除、章节关联和状态查询。复用 `lib/document/extract.ts`、`lib/document/types.ts`、`lib/rag/ingest/document.ts` 与资产存储。把资料版本、原件引用、解析配置和段落定位保存到课程作用域内。教师操作在 `lib/saas/http.ts` 接入，在 `components/saas/school-desk.tsx` 增加课程资料入口与处理状态。
- **持久化检索。** 在 `lib/rag/providers/` 新增 PostgreSQL 索引适配器，沿用 `lib/rag/types.ts` 的资源、分块与作用域类型。保存每次构建的资料版本清单、解析及分块版本、embedding 签名和检索配置。以 `in-memory-lexical-index.ts` 作为关键词基线，对同一批中文资料比较关键词、向量及混合召回。检索先按服务端授权范围和当前索引版本过滤，再排序。
- **发布与恢复。** 新增独立索引任务，借鉴 `lib/saas/generation-jobs.ts` 中已有的领取、心跳、断点和失租保护，将索引状态独立保存。构建期间保持旧索引可用。新版本发布前检查当前任务仍持有执行权、资料版本快照仍有效、产物可读且样本查询命中预期。发布事务同时切换当前索引和对应查询配置，防止旧任务或过期配置覆盖新结果。有有效旧版本时，构建失败保持旧版本可查并展示任务错误。资料删除、撤销授权时，读侧立即过滤，即使仍在用旧索引。按文件续跑时检查来源与构建配置均匹配后再复用向量。
- **验收。** 真实 PostgreSQL 重启后可查询。模拟构建中止和并发发布，旧任务无法覆盖新结果。用相同维度的两个模型验证签名隔离。资料更新后新查询只使用新版本，删除或撤权后旧版本也无法检索。留存课程资料、索引状态与引用的桌面端截图。

## U05 · 可引用的助教与评测

DeepTutor 的 `SourceRef` 保存文档标识、文件摘要、页码和解析签名，服务端解析引用时复查当前授权。其评测器用固定题目和预期证据片段统计召回与排序，把检索失败单列。知序的评测还需检查最终回答的证据支持情况，并用学校与课程权限测试覆盖越权场景。[原页引用](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/services/rag/source_pages.py#L28-L105) · [检索评测器](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/services/rag/eval/runner.py#L182-L256)

- **服务端上下文。** 在 `app/api/chat/route.ts` 与 `lib/orchestration/stateless-generate.ts` 的高校问答路径接入检索。课程线索从课时 ID 解析，结合 `lib/saas/courses.ts` 的课程团队权限和 `lib/saas/lessons.ts` 的课时访问判断生成可信检索范围。学生入口另校验当前在册与已发布课时。将检索过的证据 ID 和片段交给模型，返回前校验引用 ID 属于本轮证据。依据不足时显示明确反馈。
- **引用协议与界面。** 在 `lib/types/chat.ts` 为 SSE 增加结构化引用，复用资料 ID、资料版本、页码或段落标识。在 `components/chat/use-chat-sessions.ts` 消费引用事件，由 `components/chat/chat-session.tsx` 渲染证据卡，新增经授权的原文预览入口。用户点击时再检查课程和资料权限，版本已停用时提示引用失效。教师可报告引用不匹配并保留引用标识供复核。
- **权限与评测。** 借鉴 DeepTutor 按模式限制工具执行，知序先区分课程答疑、正式考核和教师建设动作。工具执行由服务端身份与当前教学场景共同约束。将主清单已有的 50 题基准落为教师审核样例，记录预期证据位置、拒答或权限预期，保存每次运行的索引、模型、提示和耗时。比较 Recall@K 与 MRR，另由教师抽检回答和引用。覆盖无答案、冲突资料、跨课程、撤权和资料中的提示注入。[模式规则](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/capabilities/mastery/mode.py#L55-L120)

## U06 · 图谱节点的可核验来源

- **落点。** `lib/saas/knowledge-extract.ts` 当前从文本抽取知识点，短期可继续复用现有抽取能力。接入 U04 后，提交可检索的分块及结构化标识，验证模型返回的来源属于本次输入。在 `lib/saas/knowledge.ts` 建立节点与资料版本、分块的关联，并在 `components/saas/course-knowledge.tsx` 给草稿和已审核节点增加授权原文入口。
- **验收。** 教师审核时能从知识点回到正确页或段。合并节点时保留去重后的有效来源。替换教材时把受影响节点标记为待复核。U06 的先修、教学目标、问题与审核仍由课程领域模型表达，检索证据通过引用关联。上游方法参考 U05 的原页引用实现。

## U07 · 版本化题库、题源与评分复核

DeepTutor 的个人题本支持按来源、知识点、错题和标签筛选。批量导入用预览、内容摘要去重和事务确认。其练习服务将待提交题目与服务端答案分开管理，并为每道题保留作答证据。知序采用这些做法建设课程题库，题目发布和教师终审仍按高校工作流处理。[题本筛选](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/api/routers/question_notebook.py#L324-L373) · [导入预览与摘要](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/services/practice/importing.py#L181-L212) · [事务确认](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/services/practice/storage.py#L325-L405) · [待作答题目结构](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/learning/models.py#L376-L444)

- **题库和导入。** 在 `lib/saas/schema.ts` 增加课程题目、修订、题源、知识点关联和组卷快照。新增题库服务并由 `lib/saas/http.ts` 接入教师工作台。文件导入可先预览逐行错误和重复项，确认后幂等写入草稿。资料出题复用 U04 授权证据，保存资料版本与页段。题干、选项、答案和量规修改产生新修订。图谱问题节点和题库题目通过关联共享知识点。
- **作答和改判。** 在 `lib/saas/learning-results.ts` 保存实际发给学生的题目版本、教学班和逐题结果。在 `lib/quiz/grading.ts` 扩展客观判分，在 `components/scene-renderers/quiz-view.tsx` 支持新题型，旧课堂继续走现有作答路径。学生答题负载只含必要题面字段。主观题 AI 建议分、依据和置信不足状态单独保存，由 `components/saas/lesson-results-dialog.tsx` 进入教师终审与改判审计。[上游语义评分校验](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/learning/semantic_assessment.py#L196-L251)
- **验收。** 重复确认同一导入只写入一次。相似题目可由教师决定是否保留。未审核题进不了正式组卷。改题或改量规后，旧作答仍能用当时版本复核。低置信主观题停留在待复核，教师改判有记录。

## U08 · 教师确认的变更预览

DeepTutor 在副本上运行真实的大纲修改逻辑，保存差异、基础版本和前后状态摘要。提交时应用已保存的提案，基础版本变动则拒绝覆盖，重复提交回传已应用版本。[预览与提交](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/learning/service.py#L1945-L2054)

- **落点。** 在 `lib/saas/lesson-revision.ts` 和 `components/saas/lesson-revision-dialog.tsx` 扩展现有课件修改流程，由服务端保存提案、基础版本及涉及的课件、题目和来源变更。后续 U08 的课程版本发布链路复用 U03 授权，在 `app/api/stages/[id]/publish/route.ts` 现有课时发布入口接入服务端版本检查。教师确认时对已审阅提案发布，版本过期提示重新预览。
- **验收。** 教师能看到将改动的内容。审核等待期间另一教师修改草稿，旧提案无法覆盖。重复确认不会产生两份版本。现有已发布课程内容及历史作答在草稿编辑阶段仍可查。

## U15 · 单篇文献阅读与划词问答

DeepTutor 的阅读引用绑定资料版本和阅读单元，解析时检查当前授权。划词操作先在可见文本中定位，再选取有限的周边上下文。[阅读引用](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/reading/references.py#L84-L160) · [划词上下文](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/reading/_grounding.py#L33-L105)

- **落点。** 在学校工作台的课程资料列表新增“阅读”入口。阅读工作台复用 U04 资料版本和 U05 原页预览。阅读请求提交资料、所选页或段和选区，由服务端解析并核对原文。解释与摘要先限定到当前文献。要点、摘要和选段出题保留来源，出题结果进入 U07 草稿审核。
- **验收。** 中文、英文论文各完成一次“打开原文 → 选段追问 → 点击引用回原页”。测到跨文档限制、无匹配选区与资料替换后的提示。脑图、词云按 U15 既定子项验收，划词问答可以单独交付。

## U17 · 错题、掌握证据和可解释推题

DeepTutor 将错题状态和复习事件分开记录，重复提交按请求 ID 处理。掌握度使用同一知识点的近期有效作答，并对极少样本设上限。组题共享练习进度，各子题独立记录结果。知序先验证正式班级数据和题目关联，再比较不同统计口径。[错题事务](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/services/practice/storage.py#L207-L304) · [掌握度公式](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/learning/mastery.py#L15-L37) · [按子题处理作答](https://github.com/HKUDS/DeepTutor/blob/122cd9846e692fe8e5637815a626e906d4f7dc9c/deeptutor/learning/service.py#L1435-L1589)

- **正式证据。** 复用 `lib/saas/data-origin.ts` 的数据来源与 `lib/saas/learning-results.ts` 的作答和复核入口。新增逐题证据查询，按学校、课程、教学班、学生、题目版本和知识点限定范围。显式校验用户所选教学班的当前在册关系。现有汇总取每个场景最近作答，逐题证据需要保留历史。教师预览、测试席位、自评和待批阅在各自页面展示，仅已判定的正式作答进入掌握统计。
- **统计和推荐。** 新增知识点统计服务，公布时间窗、有效样本数、分子分母和重复作答规则。无样本显示“无正式数据”，低样本显示“证据不足”。推荐先从本课程已审核且有关联知识点的题目选择，并显示推荐理由。学生“我的课程”增加错题与自测入口，教师班级结果增加知识点概览。学情助手后接已经授权的确定性聚合数据，并标注所用班级、区间和样本量。
- **验收。** 验证同一学生跨教学班、重复提交、改判、撤销选课及零分与无数据。推荐结果能回溯到当前班的有效作答和已审核题目。组合练习按题保存作答和知识点证据。

## 后置能力与交付验证

- 多检索引擎、GraphRAG 和复杂检索重排以同一套中文题集的测评结果为立项依据。高校教学图谱继续沿 U06 建设。
- 个人学习路径、多智能体工具扩展、固定间隔复习和复杂掌握模型留待正式学习数据稳定后评估。现阶段课程范围由教师维护，学习建议基于可核查的作答证据。
- 各项建议按主清单要求留存桌面端、真实数据库、服务端路径及截图。本文依据固定提交和当前知序源码，列出的验收和改动均为实施建议。
