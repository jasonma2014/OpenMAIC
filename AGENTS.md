<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## 高校平台改造进度维护

`docs/university-platform-roadmap.md` 是高校智慧课程平台改造的唯一进度清单。

- 涉及课程、知识库、助教、图谱、题库、学习评价、学校权限、生成任务、机构授权或高校交付的工作，开始前先阅读清单，确认相关 U 编号、依赖与验收标准。
- 每次相关实现、修复、测试结果或范围变更，结束前必须同步更新该文件的任务状态、实际完成子项、验证证据、剩余问题和变更日志；不得只在聊天中汇报。
- 新需求先记录到清单。部分实现不能将整项标为完成；未执行的测试不能记为通过；历史测试、模拟接口与生产验收要明确区分。
- 复杂任务可以增加专项设计文档，但必须回链主清单；不要建立相互冲突的进度表。
- 若本次包含提交，相关文档与实现一起提交；本规则不要求自动提交或推送。仅维护文档不代表相应功能已实现。
