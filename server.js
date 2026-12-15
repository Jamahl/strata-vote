// Starts the app. Run this file however the host likes; everything else is in app.js.
import { networkInterfaces } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.js'

const port = Number(process.env.PORT ?? 4321)
createApp(fileURLToPath(new URL('strata.db', import.meta.url)), { managerPassword: process.env.MANAGER_PASSWORD }).listen(port, (error) => {
  if (error) throw error
  if (!process.env.MANAGER_PASSWORD) console.log('Set MANAGER_PASSWORD to be able to create meetings.')
  console.log(`Strata Town: http://localhost:${port}`)
  for (const address of Object.values(networkInterfaces()).flat()) {
    if (address.family === 'IPv4' && !address.internal) console.log(`For phones on this wifi: http://${address.address}:${port}`)
  }
})
