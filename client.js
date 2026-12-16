window.__ModuleLoader__.load({
  // Must equal the package name: DSH 0.3 checks that the module registers under it.
  id: '@mikaelfun/dsh-pilot-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    const zh = {
      title: 'DSH Pilot 手机端',
      caption: '用鸿蒙 App「DSH Pilot」扫码配对，之后手机直接连这台电脑，DSH 重启也不用重新登录。',
      loading: '正在读取…',
      failed: '读取失败：{message}',
      address: '手机连接地址',
      fingerprint: '证书指纹',
      pair: '配对新手机',
      pairHint: '在手机 App 首页点「+」→「扫码配对」。二维码 5 分钟内有效，只能用一次。',
      copy: '复制配对链接',
      copied: '已复制',
      copyManual: '浏览器不允许自动复制，请全选下面的链接后按 Ctrl+C：',
      devices: '已配对的设备',
      none: '还没有配对过设备',
      revoke: '撤销',
      revokeConfirm: '撤销后这台设备立即断开，要重新扫码才能再连。',
      expires: '剩余 {s} 秒',
      expired: '二维码已过期，请重新生成',
      refresh: '刷新',
    }
    const en = {
      title: 'DSH Pilot mobile',
      caption: 'Pair the Harmony "DSH Pilot" app by scanning; afterwards the phone connects directly, even across DSH restarts.',
      loading: 'Loading…',
      failed: 'Failed: {message}',
      address: 'Phone address',
      fingerprint: 'Certificate fingerprint',
      pair: 'Pair a phone',
      pairHint: 'In the app, tap "+" → "Scan to pair". The code is valid for 5 minutes and works once.',
      copy: 'Copy pairing link',
      copied: 'Copied',
      copyManual: 'The browser blocked copying. Select the link below and press Ctrl+C:',
      devices: 'Paired devices',
      none: 'No devices paired yet',
      revoke: 'Revoke',
      revokeConfirm: 'The device disconnects immediately and must pair again.',
      expires: '{s}s left',
      expired: 'Expired, generate a new code',
      refresh: 'Refresh',
    }

    const post = async (path, body) => {
      const res = await fetch(path, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      return data
    }

    const css = {
      wrap: { display: 'flex', flexDirection: 'column', gap: 16, color: 'var(--dsw-alias-label-primary)' },
      card: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 12, padding: 16, background: 'var(--dsw-alias-bg-layer-1)' },
      label: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginBottom: 4 },
      mono: { fontFamily: 'ui-monospace, monospace', fontSize: 12, wordBreak: 'break-all' },
      btn: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8, padding: '6px 12px', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 13 },
      primary: { border: 'none', borderRadius: 8, padding: '7px 14px', background: 'var(--dsw-alias-state-business-primary)', color: '#fff', cursor: 'pointer', fontSize: 13 },
      row: { display: 'flex', alignItems: 'center', gap: 12, padding: '8px 0', borderTop: '1px solid var(--dsw-alias-border-l2)' },
      hint: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' },
      error: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 13 },
    }

    function Section({ t }) {
      const [state, setState] = useState(null)
      const [error, setError] = useState('')
      const [pairing, setPairing] = useState(null)
      const [now, setNow] = useState(Date.now())
      const [copied, setCopied] = useState(false)

      const load = useCallback(() => {
        setError('')
        post('api/mobile-bridge/state').then(setState, e => setError(e.message))
      }, [])
      useEffect(() => { load() }, [load])
      useEffect(() => {
        if (!pairing) return undefined
        const timer = setInterval(() => {
          setNow(Date.now())
          // Pick up the newly paired device while the code is visible.
          post('api/mobile-bridge/state').then(setState, () => {})
        }, 2000)
        return () => clearInterval(timer)
      }, [pairing])

      const newCode = () => post('api/mobile-bridge/pairing').then(p => { setPairing(p); setNow(Date.now()) }, e => setError(e.message))
      const revoke = id => {
        if (!window.confirm(t('revokeConfirm'))) return
        post('api/mobile-bridge/revoke', { id }).then(load, e => setError(e.message))
      }
      const [showLink, setShowLink] = useState(false)
      const flash = () => { setCopied(true); setTimeout(() => setCopied(false), 1500) }
      // navigator.clipboard only exists in secure contexts (https / localhost). Over plain
      // http://<LAN IP> it is undefined, so fall back to execCommand on a temporary textarea
      // placed next to the button (inside the settings dialog, so its focus trap allows it).
      const legacyCopy = (text, anchor) => {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.setAttribute('readonly', '')
        Object.assign(ta.style, { position: 'fixed', top: '0', left: '0', width: '1px', height: '1px', opacity: '0' })
        ;(anchor || document.body).appendChild(ta)
        ta.focus()
        ta.select()
        let ok = false
        try { ok = document.execCommand('copy') } catch { ok = false }
        ta.remove()
        return ok
      }
      const copy = event => {
        const text = pairing.link
        const anchor = event?.currentTarget?.parentNode
        const fallback = () => {
          if (legacyCopy(text, anchor)) flash()
          else setShowLink(true)
        }
        if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(flash, fallback)
        else fallback()
      }
      const selectAll = event => event.currentTarget.select()

      if (error && !state) return h('div', { style: css.error }, t('failed', { message: error }), ' ', h('button', { style: css.btn, onClick: load }, t('refresh')))
      if (!state) return h('div', { style: css.hint }, t('loading'))
      const left = pairing ? Math.max(0, Math.round((pairing.expiresAt - now) / 1000)) : 0

      return h('div', { style: css.wrap },
        h('div', { style: css.hint }, t('caption')),
        error ? h('div', { style: css.error }, error) : null,
        h('div', { style: css.card },
          h('div', { style: css.label }, t('address')),
          h('div', { style: css.mono }, state.urls.join('  ')),
          h('div', { style: { ...css.label, marginTop: 10 } }, t('fingerprint')),
          h('div', { style: css.mono }, state.fingerprint.match(/.{1,4}/gu).join(' ')),
        ),
        h('div', { style: css.card },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 12 } },
            h('button', { style: css.primary, onClick: newCode }, t('pair')),
            pairing && left > 0 ? h('button', { style: css.btn, onClick: copy }, copied ? t('copied') : t('copy')) : null,
          ),
          h('div', { style: { ...css.hint, marginTop: 8 } }, t('pairHint')),
          pairing ? h('div', { style: { marginTop: 12, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6 } },
            left > 0
              ? h('img', { alt: 'QR', width: 220, height: 220, style: { borderRadius: 8, imageRendering: 'pixelated' },
                src: 'data:image/svg+xml;utf8,' + encodeURIComponent(pairing.qr) })
              : null,
            h('div', { style: css.hint }, left > 0 ? t('expires', { s: left }) : t('expired')),
            left > 0 && showLink ? h('div', { style: { ...css.hint, marginTop: 4 } }, t('copyManual')) : null,
            left > 0 && showLink ? h('textarea', {
              readOnly: true, value: pairing.link, rows: 4, onFocus: selectAll, onClick: selectAll,
              style: { ...css.mono, width: '100%', boxSizing: 'border-box', padding: 8, borderRadius: 8,
                border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent', color: 'inherit', resize: 'vertical' },
            }) : null,
          ) : null,
        ),
        h('div', { style: css.card },
          h('div', { style: css.label }, t('devices')),
          state.devices.length === 0 ? h('div', { style: css.hint }, t('none')) : null,
          ...state.devices.map(d => h('div', { key: d.id, style: css.row },
            h('div', { style: { flex: 1 } },
              h('div', null, d.label || d.id.slice(0, 8)),
              h('div', { style: css.hint }, d.createdAt ? new Date(d.createdAt).toLocaleString() : ''),
            ),
            h('button', { style: css.btn, onClick: () => revoke(d.id) }, t('revoke')),
          )),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        // Own namespace: 'dsh-pilot-bridge' is already taken by the bundle's locale/*.json (meta).
        const NS = 'dsh-pilot-bridge-panel'
        let t = (k, v) => {
          let s = zh[k] ?? en[k] ?? k
          if (v) s = s.replace(/\{(\w+)\}/gu, (m, n) => (n in v ? String(v[n]) : m))
          return s
        }
        const loc = ctx.locale
        if (loc && typeof loc.bind === 'function') {
          ctx.effect(() => {
            let undo
            try {
              if (typeof loc.register === 'function') undo = loc.register(NS, { zh, en })
              else if (typeof loc.provide === 'function') undo = loc.provide(NS, { zh, en })
            } catch (error) {
              // A second registration (e.g. hot reload) keeps the first dictionary; the panel still renders.
              console.warn('[dsh-pilot-bridge] locale', error)
            }
            return typeof undo === 'function' ? undo : () => {}
          }, 'dsh-pilot-bridge: dictionaries')
          const bound = loc.bind(NS)
          const local = t
          if (typeof bound === 'function') {
            t = (k, v) => {
              const s = bound(k, v)
              return typeof s === 'string' && s !== k ? s : local(k, v)
            }
          }
        }
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'dsh-pilot-bridge', order: 36,
          label: () => t('title'), locale: NS, inject: () => ({ t }),
        }, Section))
      },
    }
  },
})
