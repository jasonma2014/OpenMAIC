
import Link from 'next/link';

/**
 * U16-e: the notice a learner or teacher can read before using the platform.
 *
 * Deliberately static and plain: it states what is recorded, who can see it,
 * and what the platform does NOT offer yet. It must not promise a self-service
 * deletion flow that does not exist.
 */
export const dynamic = 'force-static';

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-3xl space-y-6 px-4 py-10 text-sm leading-relaxed">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">学习数据说明</h1>
        <p className="text-muted-foreground">
          本说明适用于学校为本校师生开通的课程账号。
        </p>
      </header>

      <section className="space-y-2">
        <h2 className="text-lg font-medium">平台记录什么</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>账号信息：姓名、邮箱（由学校开通时提供），以及账号所属学校与角色。</li>
          <li>学习记录：进入课堂的时间、提交的练习答案、教师判定的对错或待批阅状态。</li>
          <li>建设记录：教师上传的资料、生成的课件与练习、审核与发布状态。</li>
          <li>操作记录：读取班级结果、批阅答案、导入名册、设置测试账号等操作的时间与操作者。</li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-medium">谁能看到</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>学生本人：自己已选课程的内容与自己的作答结果。</li>
          <li>课程团队教师与学校管理员：所授课程内的学习记录，用于批阅与教学分析。</li>
          <li>其他学生、其他学校：不可见。跨校访问在服务端拒绝。</li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-medium">教师预览与测试账号</h2>
        <p>
          教师以本人身份预览课程、学校创建的测试账号所作答，均单独标记，不计入正式成绩与学情统计。
          界面会显示提示，导出材料也会分别标注。
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-medium">当前尚未提供</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>学生自助导出或删除个人数据的功能。</li>
          <li>面向学生本人的成绩单与学习报告导出。</li>
        </ul>
        <p>
          如需查询、更正或删除本人数据，请联系为你开通账号的学校管理员或任课教师，由学校按其规定处理。
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-medium">English summary</h2>
        <p className="text-muted-foreground">
          The platform records account details supplied by the school, attendance, submitted answers,
          grading status, teaching materials, and an audit trail of who read or changed learning data.
          Only the learner and the school staff responsible for the course can see those records.
          Teacher previews and school test accounts are flagged and excluded from official results.
          Self-service export or deletion is not available yet; ask the school administrator.
        </p>
      </section>

      <footer className="pt-4">
        <Link href="/" className="text-primary">
          返回首页
        </Link>
      </footer>
    </main>
  );
}
