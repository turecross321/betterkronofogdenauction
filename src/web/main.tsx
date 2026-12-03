import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Feed } from './Feed'
import './style.css'

const queries = new QueryClient({ defaultOptions: { queries: { retry: 1 } } })
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={queries}><Feed /></QueryClientProvider>)
