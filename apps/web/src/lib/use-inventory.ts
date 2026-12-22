import { useCallback, useEffect, useRef, useState } from 'react'
import type { Result } from '@/lib/api'

// Keep the last good response during refresh, but never mix usage ranges.
export function useInventory<T>(fetchData: () => Promise<Result<T>>, interval?: number) {
  const [result, setResult] = useState<{ source: typeof fetchData; data?: T; error?: string }>()
  const [refreshing, setRefreshing] = useState(false)
  const request = useRef(0)
  const load = useCallback(() => {
    const id = ++request.current
    return fetchData().then((res) => {
      if (request.current !== id) return
      setResult((prev) => res.ok ? { source: fetchData, data: res.data } : {
        source: fetchData, error: res.error.message || 'Could not load data.', data: prev?.source === fetchData ? prev.data : undefined,
      })
      setRefreshing(false)
    })
  }, [fetchData])
  useEffect(() => {
    void load()
    const timer = interval ? setInterval(load, interval) : undefined
    return () => clearInterval(timer)
  }, [load, interval])
  const current = result?.source === fetchData ? result : undefined
  return {
    data: current?.data, loadError: current?.error, loading: !current || refreshing,
    refresh: () => { setRefreshing(true); return load() },
  }
}
