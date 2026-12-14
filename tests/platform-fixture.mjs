import { createServer } from 'node:http'

/** 创建仅识别固定测试身份和测试目标的本地平台夹具。 */
export const target = { appId: 'app-a', version: 'v1', pageId: 'page-a', profile: 'PC' }
export const other = { appId: 'app-b', version: 'v1', pageId: 'page-b', profile: 'PC' }
export const owner = 'Bearer fixture-user'
export const createPlatformFixture = () => createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost')
  const { authorization } = request.headers
  const userId = authorization === owner ? 'user-a' : authorization === 'Bearer fixture-other' ? 'user-b' : undefined
  if (url.pathname !== '/kinso-auth-webmvc-login-server/info/userInfo' || request.method !== 'GET') {
    response.writeHead(500)
    response.end('Unexpected platform request')
    return
  }
  const data = userId ? { account: { userId, instituId: 'org-a' } } : undefined
  response.writeHead(data ? 200 : 403, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ success: !!data, data }))
})
