import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import '@fontsource-variable/inter'
import '@fontsource-variable/roboto'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/fira-code'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'

import App from '@/App'
import { ScrollToTop } from '@/components/scroll-to-top'
import { SessionProvider } from '@/components/session-provider'
import { ThemePreviewBridge } from '@/components/theme-preview-bridge'
import { UnsavedChangesProvider } from '@/components/unsaved-changes-provider'
import { ConfigProvider } from '@/lib/config'
import '@/index.css'

const container = document.getElementById('root')
if (!container) throw new Error('Root element #root is missing from index.html')

createRoot(container).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <ConfigProvider>
          <ThemePreviewBridge />
          <UnsavedChangesProvider>
            <ScrollToTop />
            <App />
          </UnsavedChangesProvider>
        </ConfigProvider>
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
)
