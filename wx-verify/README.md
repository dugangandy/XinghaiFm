# wx-verify · 微信小程序「业务域名」校验文件

小程序后台 → 开发管理 → 开发设置 → 业务域名 → 新增域名时，会下载一个
`MP_verify_xxxxxxxxxxxxxxxx.txt`。把它原样放进这个目录（不要改名），重启
`node tools/serve.js`，启动日志会打印：

```
微信业务域名校验 · /MP_verify_xxxxxxxxxxxxxxxx.txt（文件 .../wx-verify/MP_verify_xxxxxxxxxxxxxxxx.txt）
```

确认 `https://<你的域名>/MP_verify_xxxxxxxxxxxxxxxx.txt` 能在**不登录**的情况下
返回那串文本，再回小程序后台点保存即可。

- 路由由 `tools/serve.js` 在登录校验之前放行，只匹配站点根路径下的单层 `*.txt`，
  只读取本目录内的文件；目录里的其它文件（包括本说明）不会被暴露。
- 本目录默认在项目根下；测试或多实例可用环境变量 `FM_WX_VERIFY_DIR` 指到别处。
- 域名要求：https、已 ICP 备案（新备案域名需 24 小时后才能配置）、不能用 IP。
