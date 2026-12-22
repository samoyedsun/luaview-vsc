-- 配置示例（用于在 TRAE 中验证 Lua 脚本视图）
local BASE = "/data"

local Config = {
    name = "测试配置",
    count = 10,
    enabled = true,
    nested = { a = 1, b = "x" },
    items = { "a", "b" },
    deep = { inner = { x = 1, y = false } },
    ["str key"] = "v",
    [9] = 99,
    ref = BASE .. "/path",
}

local Single = 42
local a, b = 1, 2

function Util.Helper(p)
    local tmp = p + 1
    return tmp
end
