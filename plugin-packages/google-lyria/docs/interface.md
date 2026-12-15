# Google Lyria 接口字段

## 协议身份

- 插件 ID：`google-lyria`。
- Provider ID：`gemini-lyria-music`。
- 能力：`audio`。
- 默认 Base URL：`https://generativelanguage.googleapis.com`。
- 鉴权驱动：`google-api-key`。
- 创建：`POST /v1beta/interactions`。
- 生命周期：同步响应。

## 配置字段

| 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| `apiKey` | secret | 是 | API Key |

## 统一字段映射

| 统一字段 | 类型 | 必填 | 上游映射 | 说明 |
| --- | --- | --- | --- | --- |
| `model` | string | 是 | `model` | 音频模型 ID。 |
| `prompt` | string | 是 | `input` | 描述音乐风格、乐器或歌词的提示词。 |

## 上游请求模板逐字段清单

下表由插件请求模板生成，覆盖 body、query、headers 和 multipart 文件声明中的每个字段。

| 上游位置 | 值或转换表达式 |
| --- | --- |
| `create.method` | `"POST"` |
| `create.path` | `"/v1beta/interactions"` |
| `create.contentType` | `"application/json"` |
| `create.body.model` | `{"$ref":"request.model"}` |
| `create.body.input` | `{"$ref":"request.prompt"}` |
| `create.body.store` | `false` |
| `create.body.response_format.type` | `"audio"` |
| `create.headers.Api-Revision` | `"2026-05-20"` |

## Provider 扩展键

- 无额外扩展键。

动态模型或工作流允许使用文档声明的完整 `parameters/input/extra_body` 对象；该对象是协议本身的开放 schema，不会被宿主裁剪。

## 响应映射逐字段清单

| 映射位置 | 上游路径或转换表达式 |
| --- | --- |
| `response.taskId` | `{"$ref":"response.id"}` |
| `response.status` | `{"$if":{"condition":{"$eq":[{"$ref":"response.status"},"incomplete"]},"then":"failed","else":{"$ref":"response.status"}}}` |
| `response.errorPaths[0]` | `"error.code"` |
| `response.messagePaths[0]` | `"error.message"` |
| `response.messagePaths[1]` | `"status"` |
| `response.audios` | `{"$map":{"from":{"$filter":{"from":{"$flatMap":{"from":{"$filter":{"from":{"$ref":"response.steps"},"as":"step","where":{"$eq":[{"$ref":"step.type"},"model_output"]}}},"as":"step","in":{"$ref":"step.content"}}},"as":"part","where":{"$and":[{"$eq":[{"$ref":"part.type"},"audio"]},{"$ref":"part.data"}]}}},"as":"part","in":{"dataUrl":{"$concat":["data:",{"$coalesce":[{"$ref":"part.mime_type"},"audio/mpeg"]},";base64,",{"$ref":"part.data"}]}}}}` |

## 响应与错误

插件把上游 task/status/text/media/usage 映射为统一结果。临时媒体 URL 标记为 ephemeral，由宿主立即下载持久化。HTTP 错误、业务 code 和 error object 保持失败语义，不包装成成功。

## 兼容边界

使用 Gemini Developer API 项目额度。从音乐提示词生成 MP3。

<!-- CATSTV_PLUGIN_MANIFEST_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "beeftv.plugin/v2",
  "id": "google-lyria",
  "name": "Google Lyria",
  "version": "2.0.0",
  "author": "BeefTV Contributors",
  "description": "Google Lyria 独立请求协议插件。",
  "documentation": "<当前插件的完整 documentation，由 README.md 与 docs/interface.md 拼接而成；为避免 JSON 递归，此处不重复展开正文。>",
  "permissions": [
    "generation.run",
    "media.read"
  ],
  "configuration": {
    "fields": [
      {
        "name": "apiKey",
        "type": "secret",
        "label": "API Key",
        "required": true
      }
    ]
  },
  "contributes": {
    "providers": [
      {
        "id": "gemini-lyria-music",
        "label": "Google Lyria",
        "capabilities": [
          "audio"
        ],
        "scopes": [
          "admin.system-channel",
          "user.custom-channel",
          "canvas",
          "creation",
          "agent"
        ],
        "baseUrl": "https://generativelanguage.googleapis.com",
        "requiresPublicMediaUrls": false,
        "auth": {
          "type": "google-api-key",
          "field": "apiKey"
        },
        "parameters": [
          {
            "name": "model",
            "type": "string",
            "required": true,
            "mapping": "model",
            "description": "音频模型 ID。"
          },
          {
            "name": "prompt",
            "type": "string",
            "required": true,
            "mapping": "input",
            "description": "描述音乐风格、乐器或歌词的提示词。"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/v1beta/interactions",
          "contentType": "application/json",
          "body": {
            "model": {
              "$ref": "request.model"
            },
            "input": {
              "$ref": "request.prompt"
            },
            "store": false,
            "response_format": {
              "type": "audio"
            }
          },
          "headers": {
            "Api-Revision": "2026-05-20"
          }
        },
        "response": {
          "taskId": {
            "$ref": "response.id"
          },
          "status": {
            "$if": {
              "condition": {
                "$eq": [
                  {
                    "$ref": "response.status"
                  },
                  "incomplete"
                ]
              },
              "then": "failed",
              "else": {
                "$ref": "response.status"
              }
            }
          },
          "errorPaths": [
            "error.code"
          ],
          "messagePaths": [
            "error.message",
            "status"
          ],
          "audios": {
            "$map": {
              "from": {
                "$filter": {
                  "from": {
                    "$flatMap": {
                      "from": {
                        "$filter": {
                          "from": {
                            "$ref": "response.steps"
                          },
                          "as": "step",
                          "where": {
                            "$eq": [
                              {
                                "$ref": "step.type"
                              },
                              "model_output"
                            ]
                          }
                        }
                      },
                      "as": "step",
                      "in": {
                        "$ref": "step.content"
                      }
                    }
                  },
                  "as": "part",
                  "where": {
                    "$and": [
                      {
                        "$eq": [
                          {
                            "$ref": "part.type"
                          },
                          "audio"
                        ]
                      },
                      {
                        "$ref": "part.data"
                      }
                    ]
                  }
                }
              },
              "as": "part",
              "in": {
                "dataUrl": {
                  "$concat": [
                    "data:",
                    {
                      "$coalesce": [
                        {
                          "$ref": "part.mime_type"
                        },
                        "audio/mpeg"
                      ]
                    },
                    ";base64,",
                    {
                      "$ref": "part.data"
                    }
                  ]
                }
              }
            }
          }
        }
      }
    ]
  }
}
```
<!-- CATSTV_PLUGIN_MANIFEST_END -->
