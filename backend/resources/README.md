# Adobe-GB1 中文字符映射

原始数据来自 Adobe 官方 [Adobe-GB1-UCS2](https://github.com/adobe-type-tools/mapping-resources-pdf/blob/2dd5e53fb74a01718b9dfd448a0d1cce6fff2aa5/pdf2unicode/Adobe-GB1-UCS2)，版本 9.000。文件头保留版权声明和 BSD 三条款许可。UTF-8 字节的 SHA-256 为 `368b40ec05568faf323cfbbddf23c60d566bbc88e366981eb6541b026381a3b8`。

仅当页面的 Type 0 字体使用 Identity-H 或 Identity-V、声明 Adobe 的 GB1 字符集合且未提供 ToUnicode 时，`pdf_text.py` 才按页提供映射。显式的字体映射优先。保留原件和物理页码，正文提取不包含 OCR 或公式重新排版。部署后端时请保留这个资源目录。
