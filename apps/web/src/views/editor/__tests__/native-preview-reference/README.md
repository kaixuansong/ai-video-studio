# 原生预览迁移参考

PR-114已删除原生成片播放器。这里是旧实现和直接驱动HTML媒体事件的测试原稿，不编译、不参与Vitest，不是备用引擎；保留原稿以免覆盖未提交的历史业务断言。

现行页面契约在上级EditorPage.spec.ts，真实解码在e2e/editor-preview.spec.ts。旧页面完整原稿是上级EditorPage.native-preview.spec.ts.archive。新定向测试不等价于原379项页面覆盖，剩余业务断言需要逐项改为WebAV契约，不能宣称全量回归通过。
