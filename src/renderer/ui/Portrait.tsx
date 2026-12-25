import { useMemo } from 'react'
import type { Appearance } from '../../shared/model'
import { skins } from '../game/catalog'
import { doll } from '../game/characters'
import { url } from '../game/assets'

export function Portrait({ a }: { a: Appearance }) {
  const src = useMemo(
    () => skins[a.skinId]?.portrait ?? url('portraits/' + a.skinId) ?? doll(a).toDataURL(),
    [a.hair, a.clothes, a.accent, a.skinId, skins[a.skinId]?.portrait],
  )
  return (
    <img
      className="portrait"
      style={{ imageRendering: skins[a.skinId]?.renderMode === 'smooth' ? 'auto' : undefined }}
      src={src}
      onError={(e) => {
        const fallback = doll(a).toDataURL()
        if (e.currentTarget.src !== fallback) e.currentTarget.src = fallback
      }}
      alt=""
    />
  )
}
