// 测试脚本共用：脚本已挪到 scripts/，后端依赖与 .env 仍在 shop-server/。
// 从后端目录显式加载 dotenv 与 .env，保证 config 能读到环境变量；Key 不打印明文。
const path = require('path')
const dotenv = require(path.resolve(__dirname, '../shop-server/node_modules/dotenv'))
dotenv.config({ path: path.resolve(__dirname, '../shop-server/.env') })
