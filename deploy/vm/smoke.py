#!/usr/bin/python3 -I
"""Root-owned staging checks. Read credentials only from the server, never log responses."""
import http.client
import json
import socket
import ssl
from http.cookies import SimpleCookie

with open('/etc/zhixu-smoke.json') as f:
    cfg = json.load(f)
host = cfg['host']
cookies = SimpleCookie()


def request(path, expected=200, payload=None):
    conn = http.client.HTTPSConnection(host, timeout=20)
    # Test the actual TLS virtual host without relying on external DNS.
    conn.sock = ssl.create_default_context().wrap_socket(
        socket.create_connection(('127.0.0.1', 443), timeout=20), server_hostname=host)
    headers = {'Cookie': '; '.join(k + '=' + v.value for k, v in cookies.items())}
    if payload is not None:
        headers['Content-Type'] = 'application/json'
    conn.request('GET' if payload is None else 'POST', path,
                 None if payload is None else json.dumps(payload), headers)
    response = conn.getresponse()
    data = response.read()
    for item in response.headers.get_all('Set-Cookie', []):
        cookies.load(item)
    conn.close()
    if response.status != expected:
        raise RuntimeError('unexpected HTTP status ' + str(response.status))
    return data


request('/', 302)
request('/login')
request('/api/saas/session', 401)
request('/api/generate/scene-outlines-stream', 401)
request('/api/saas/generation/worker', 404)
request('/api/saas/register', 403)
if json.loads(request('/api/access-code/status'))['enabled']:
    raise RuntimeError('access code enabled')
request('/api/saas/login', payload=cfg['login'])
try:
    if json.loads(request('/api/saas/session'))['role'] != 'org_admin':
        raise RuntimeError('wrong account role')
    doc = json.loads(request('/api/persistence/documents/' + cfg['stage']))
    if not doc.get('scenes'):
        raise RuntimeError('missing course')
    print('HTTPS, access controls, login and persisted lesson OK')
finally:
    request('/api/saas/logout', payload={})
request('/api/saas/session', 401)
