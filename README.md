# 叠景 · 溶图工作室

把喜欢的角色放进喜欢的风景。叠景会找出窗光照来的方向，让发梢、脸颊和衣服一起受光，也会尝试把近处的桌沿和椅背放回人物前面。

**[下载 Windows x64 完整版](https://github.com/ATemmie/RongtuStudio/releases/latest)**　·　[更新说明](CHANGELOG.md)

![相同构图下的旧版与新版效果](docs/comparison.png)

## 第一次使用

1. 在发行页面的 Assets 中选择文件名带有 **win-x64** 的 ZIP。完整解压，双击 **叠景.exe**。请保留旁边的 app 和 runtime 文件夹。
2. 把风景和人物一起拖进画布，或分别点击「换背景」「换人物」。顺序反了就点两张素材之间的互换按钮。
3. 拖动人物，滚轮调整大小。点右侧风格缩略图试色，按住空格查看调光前的画面。如果桌沿挡错了位置，用「前景」涂出或擦回。
4. 点「导出图片」分享 PNG 或 JPEG。点「保存」得到可以继续修改的 .diejing 工程。工程包含原始图片，分享前请确认可以公开。

![叠景工作区](docs/studio.png)

透明 PNG 可以直接用。复杂插画可在「抠图」中选「立绘精抠」，照片可选「人像照片」。想换几个背景时，先点「查看并保存透明人物」，以后就能复用修好的轮廓。

## 本机处理与隐私

- Windows 10/11 x64，需要 .NET Framework 4.8 和 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。完整包已附带识别模型，正常溶图可断网进行。显卡加速不可用时，兼容模式下的效果和速度会有差异。
- 默认在当前 Windows 用户下留存最近六份草稿。可在「草稿」中关闭自动留存，已有草稿可逐份删除。
- 联网创作可选。使用 OpenAI API 需要自己的密钥，生成时会发送对应的描述和参考素材，可能计费。选择 Codex 会打开待发送的草稿。分享软件请使用原始发行包，不要分享个人应用数据目录。

## 从源码构建

源码包和可直接运行的发行包分开提供。构建需要 Windows x64、.NET Framework 4.8、PowerShell 和 NuGet CLI。

1. 从同一版本发行包把 app/vendor 下的三个 .onnx 文件按原路径复制到源码目录。也可根据下方来源文件自行获取并校验。
2. 在项目根目录执行以下命令。如已安装相同版本的 WebView2 SDK，可跳过第一行。

```powershell
nuget install Microsoft.Web.WebView2 -Version 1.0.3719.77 -OutputDirectory .\obj -ExcludeVersion -Source https://api.nuget.org/v3/index.json
.\desktop\build.ps1
```

模型、推理运行库的来源和校验值见 [立绘与深度](app/vendor/sight/SOURCES.txt) 和 [人像与运行库](app/vendor/portrait/SOURCES.txt)。第三方组件遵循各自附带的许可与声明。
