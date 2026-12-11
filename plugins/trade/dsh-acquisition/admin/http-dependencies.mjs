/** HTTP and database libraries shared by the company server and desktop login. */
import { createRequire } from 'node:module'

const require = createRequire(new URL('../runtime/package.json', import.meta.url))
export const { createPool } = require('mysql2/promise')
export const express = require('express')
export const { rateLimit } = require('express-rate-limit')
export const { z } = require('zod')
