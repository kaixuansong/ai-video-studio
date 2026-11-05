# 原生预览时代的E2E原稿

这些用例直接读取preview-video、background-audio、video.currentTime或原生播放事件，PR-114后不再是有效入口，原稿保留但不进入默认Playwright。

当前唯一预览的真实媒体验收由../editor-preview.spec.ts复用../check-project-preview.mjs --editor。此场景只验证有限编辑/历史/保存快照及播放释放，不替代旧真实MySQL持久化、音量、Agent、媒体恢复等专项覆盖；这些业务断言需要按新引擎逐项迁移后再恢复。不要将归档等同测试已全部迁移。
