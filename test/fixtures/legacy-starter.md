# 序曲工作台

- 准备工作
  - 约束：每次修改先检查差异，再合入当前分支
  - 为这个项目编写一份简明的 README <!-- kind:task -->
- 开发与审阅 <!-- pipeline:sequential max_retries:2 -->
  - 为项目添加一个简单的命令行示例 <!-- kind:task run:example-dev role:dev -->
  - @codex 检查示例的可用性与错误处理 <!-- run:example-review role:review after:example-dev -->
- 收件箱
