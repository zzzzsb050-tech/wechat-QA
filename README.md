# 课程资料问答

微信小程序里的个人课程资料库。首页打开就是对话，底部输入框可以向全部资料或指定讲义提问。答案中的编号可以打开相应的原文片段和位置。

## 本地启动

需要 Python 3.11 或更新版本、[uv](https://docs.astral.sh/uv/) 和微信开发者工具。

```powershell
cd backend
uv run --locked uvicorn main:app --host 127.0.0.1 --port 8765
```

在微信开发者工具中导入 `miniprogram/`。本地接口地址集中在 `miniprogram/app.js`。使用游客 AppID 和本机地址时，在开发者工具里联调。真机需要把地址换成设备可访问的 HTTPS 后端，并在相应小程序后台配置请求和上传合法域名。

## 使用

1. 首次使用时，从首页打开「模型设置」，选服务商，填写模型名和自己的 API Key。保存后点击测试连接。
2. 打开「我的资料」，从微信会话选择待导入文件。支持 PDF、DOCX、PPTX、TXT、Markdown 和 CSV，每份最多 50 MiB。扫描 PDF 需要先做 OCR，PDF 的位置以文件物理页号为准。
3. 回到首页，在底部输入问题，可以选择全部资料或一份讲义作为范围。文字答案来自所选模型。点击引用可以打开资料库中对应的原文。
4. 连接失败时仍可使用「搜原文」。也可打开样例资料，熟悉原文浏览和收藏流程。

## 数据与模型

- 每台设备在小程序里保存自己的工作区凭证。工作区保存在后端，包含解析后的资料和模型配置。清除设备凭证会失去对这个工作区的访问。
- 模型密钥由后端加密保存，已保存的密钥不会通过接口返回。模型调用会把当前问题和少量相关原文发送给所选服务商。请导入你有权处理的资料。
- 使用预设服务商时，在小程序内可配置模型和密钥。使用自定义的 OpenAI 兼容 API 时，由后端管理员先以逗号分隔的 `QA_ALLOWED_API_BASE_URLS` 配置允许的 HTTPS 基址，再在小程序里填写其中一个基址。基址应包含该服务所需的 `/v1` 等版本前缀。
- 默认运行数据目录为 `backend/runtime/`。备份工作区时一并保留数据库和对应的加密密钥文件。也可以由部署环境提供固定的 Fernet 密钥 `QA_ENCRYPTION_KEY`。实际密钥和数据库均应放在 Git 之外。

## 核心流程

```text
微信小程序选择文件 → FastAPI 解析并保存资料
提出问题 → 检索当前工作区的相关片段 → 调用用户配置的模型
返回回答和引用 → 点击查看原文
```

问答按检索结果限制模型使用的材料，资料不足时会提示换个问法或补充资料。后端只接受能对应到本次检索结果的引用编号。

## 验证

后端测试使用临时数据库和模拟模型服务，覆盖上传、配置、问答、引用、隔离和重启后的数据恢复。它们不会消耗模型额度。

```powershell
cd backend
uv run --locked pytest -q
cd ..
node --test tooling/frontend-test/*.test.cjs
$env:WCC_BIN = '微信开发者工具中包含 wcc.exe 和 wcsc.exe 的目录'
node tooling/frontend-test/check-native.cjs
```

项目以 [课程资料检索与原文定位](https://github.com/zzzzsb050-tech/course-material-finder) 的资料浏览、原文检索和收藏为基础，新增独立工作区、用户上传、模型 API 配置和资料问答。正式向公众提供 AI 生成回答前，应按实际功能核对 [微信小程序服务类目](https://developers.weixin.qq.com/miniprogram/product/material/)。
