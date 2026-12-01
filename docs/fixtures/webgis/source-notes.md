# 本地验证资料（WebGIS）

用途：U06-b 知识点抽取的**真实模型**验收输入。

## 来源与许可

- 中文维基百科条目《地图投影》《地理信息系统》，CC BY-SA 4.0。
- 2026-11-30 通过 MediaWiki Action API 抓取纯文本（`explaintext=1`、`variant=zh-cn`）。
- 仅作测试输入：它是公开百科内容，不是课程教材，也不代表任何学校的大纲。

## 为什么用这份资料

- 有明确的基础→应用的先后：[[地图投影]] 讲“怎么把球面放到平面”，[[地理信息系统]] 讲“用这套坐标去管理空间数据”。
- 术语密集（投影、坐标系、经纬度、栅格、矢量、拓扑），适合检验“title 用资料里出现的术语”这条规则。
- 长度约 1.9 万字符，接近接口上限 20000，同时覆盖长文本路径。

## 文件

- `webgis-lecture.txt`：抽取用的正文，纯文本、无 Markdown 语法。

## 复现方式

```bash
pnpm dlx tsx scripts/knowledge-extract-live.mts docs/fixtures/webgis/webgis-lecture.txt
```
