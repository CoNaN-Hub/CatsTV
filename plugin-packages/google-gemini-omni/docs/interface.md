# Google Gemini Omni Flash 接口字段

## 协议身份

- 插件 ID：`google-gemini-omni`。
- Provider ID：`gemini-omni-video`。
- 能力：`video`。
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
| `model` | string | 是 | `model` | 视频模型 ID。 |
| `prompt` | string | 是 | `prompt/content/input` | 视频提示词。 |
| `images` | media[] | 否 | `first/last/reference image` | 显式 role 图片输入。 |
| `duration` | integer | 否 | `duration/seconds` | 时长秒数。 |
| `aspectRatio` | string | 否 | `ratio/aspect_ratio/size` | 画幅比例或尺寸。 |
| `resolution` | string | 否 | `resolution` | 分辨率档位。 |

## 上游请求模板逐字段清单

下表由插件请求模板生成，覆盖 body、query、headers 和 multipart 文件声明中的每个字段。

| 上游位置 | 值或转换表达式 |
| --- | --- |
| `create.method` | `"POST"` |
| `create.path` | `"/v1beta/interactions"` |
| `create.contentType` | `"application/json"` |
| `create.body.model` | `{"$ref":"request.model"}` |
| `create.body.store` | `false` |
| `create.body.input` | `{"$if":{"condition":{"$gt":[{"$len":{"$ref":"request.images"}},0]},"then":{"$concatArrays":[{"$map":{"from":{"$sortByOrder":{"$ref":"request.images"}},"as":"media","in":{"$if":{"condition":{"$ref":"media.dataUrl"},"then":{"type":"image","mime_type":{"$dataMime":{"$ref":"media.dataUrl"}},"data":{"$dataPayload":{"$ref":"media.dataUrl"}}},"else":{"type":"image","mime_type":{"$omitEmpty":{"$ref":"media.mimeType"}},"uri":{"$ref":"media.url"}}}}}},[{"type":"text","text":{"$ref":"request.prompt"}}]]},"else":{"$ref":"request.prompt"}}}` |
| `create.body.response_format.type` | `"video"` |
| `create.body.response_format.aspect_ratio` | `{"$omitEmpty":{"$ref":"request.aspectRatio"}}` |
| `create.body.response_format.duration` | `{"$omitEmpty":{"$if":{"condition":{"$gt":[{"$ref":"request.duration"},0]},"then":{"$concat":[{"$ref":"request.duration"},"s"]},"else":null}}}` |
| `create.body.response_format.resolution` | `{"$omitEmpty":{"$if":{"condition":{"$in":[{"$lower":{"$ref":"request.resolution"}},["360","720"]]},"then":{"$concat":[{"$ref":"request.resolution"},"p"]},"else":{"$lower":{"$ref":"request.resolution"}}}}}` |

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
| `response.videos` | `{"$map":{"from":{"$filter":{"from":{"$flatMap":{"from":{"$filter":{"from":{"$ref":"response.steps"},"as":"step","where":{"$eq":[{"$ref":"step.type"},"model_output"]}}},"as":"step","in":{"$ref":"step.content"}}},"as":"part","where":{"$and":[{"$eq":[{"$ref":"part.type"},"video"]},{"$ref":"part.data"}]}}},"as":"part","in":{"dataUrl":{"$concat":["data:",{"$coalesce":[{"$ref":"part.mime_type"},"video/mp4"]},";base64,",{"$ref":"part.data"}]}}}}` |

## 响应与错误

插件把上游 task/status/text/media/usage 映射为统一结果。临时媒体 URL 标记为 ephemeral，由宿主立即下载持久化。HTTP 错误、业务 code 和 error object 保持失败语义，不包装成成功。

## 兼容边界

使用 Gemini Developer API 项目额度。支持文生视频和参考图片输入，输出带原生音轨的 MP4。当前使用内联交付，提供 360p 和 720p。

<!-- CATSTV_PLUGIN_MANIFEST_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "catstv.plugin/v2",
  "id": "google-gemini-omni",
  "name": "Google Gemini Omni Flash",
  "version": "2.0.0",
  "author": "BeefTV Contributors",
  "description": "Google Gemini Omni Flash 独立请求协议插件。",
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
        "id": "gemini-omni-video",
        "label": "Google Gemini Omni Flash",
        "capabilities": [
          "video"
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
            "description": "视频模型 ID。"
          },
          {
            "name": "prompt",
            "type": "string",
            "required": true,
            "mapping": "prompt/content/input",
            "description": "视频提示词。"
          },
          {
            "name": "images",
            "type": "media[]",
            "required": false,
            "mapping": "first/last/reference image",
            "description": "显式 role 图片输入。"
          },
          {
            "name": "duration",
            "type": "integer",
            "required": false,
            "mapping": "duration/seconds",
            "description": "时长秒数。"
          },
          {
            "name": "aspectRatio",
            "type": "string",
            "required": false,
            "mapping": "ratio/aspect_ratio/size",
            "description": "画幅比例或尺寸。"
          },
          {
            "name": "resolution",
            "type": "string",
            "required": false,
            "mapping": "resolution",
            "description": "分辨率档位。"
          }
        ],
        "validations": [
          {
            "assert": {
              "$and": [
                {
                  "$eq": [
                    {
                      "$len": {
                        "$ref": "request.videos"
                      }
                    },
                    0
                  ]
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$ref": "request.audios"
                      }
                    },
                    0
                  ]
                }
              ]
            },
            "message": "当前 Omni 视频协议仅支持文本和参考图片"
          },
          {
            "assert": {
              "$in": [
                {
                  "$lower": {
                    "$ref": "request.resolution"
                  }
                },
                [
                  "",
                  "360",
                  "360p",
                  "720",
                  "720p"
                ]
              ]
            },
            "message": "当前 Omni 视频协议支持 360p 和 720p"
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
            "store": false,
            "input": {
              "$if": {
                "condition": {
                  "$gt": [
                    {
                      "$len": {
                        "$ref": "request.images"
                      }
                    },
                    0
                  ]
                },
                "then": {
                  "$concatArrays": [
                    {
                      "$map": {
                        "from": {
                          "$sortByOrder": {
                            "$ref": "request.images"
                          }
                        },
                        "as": "media",
                        "in": {
                          "$if": {
                            "condition": {
                              "$ref": "media.dataUrl"
                            },
                            "then": {
                              "type": "image",
                              "mime_type": {
                                "$dataMime": {
                                  "$ref": "media.dataUrl"
                                }
                              },
                              "data": {
                                "$dataPayload": {
                                  "$ref": "media.dataUrl"
                                }
                              }
                            },
                            "else": {
                              "type": "image",
                              "mime_type": {
                                "$omitEmpty": {
                                  "$ref": "media.mimeType"
                                }
                              },
                              "uri": {
                                "$ref": "media.url"
                              }
                            }
                          }
                        }
                      }
                    },
                    [
                      {
                        "type": "text",
                        "text": {
                          "$ref": "request.prompt"
                        }
                      }
                    ]
                  ]
                },
                "else": {
                  "$ref": "request.prompt"
                }
              }
            },
            "response_format": {
              "type": "video",
              "aspect_ratio": {
                "$omitEmpty": {
                  "$ref": "request.aspectRatio"
                }
              },
              "duration": {
                "$omitEmpty": {
                  "$if": {
                    "condition": {
                      "$gt": [
                        {
                          "$ref": "request.duration"
                        },
                        0
                      ]
                    },
                    "then": {
                      "$concat": [
                        {
                          "$ref": "request.duration"
                        },
                        "s"
                      ]
                    },
                    "else": null
                  }
                }
              },
              "resolution": {
                "$omitEmpty": {
                  "$if": {
                    "condition": {
                      "$in": [
                        {
                          "$lower": {
                            "$ref": "request.resolution"
                          }
                        },
                        [
                          "360",
                          "720"
                        ]
                      ]
                    },
                    "then": {
                      "$concat": [
                        {
                          "$ref": "request.resolution"
                        },
                        "p"
                      ]
                    },
                    "else": {
                      "$lower": {
                        "$ref": "request.resolution"
                      }
                    }
                  }
                }
              }
            }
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
          "videos": {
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
                          "video"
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
                        "video/mp4"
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
