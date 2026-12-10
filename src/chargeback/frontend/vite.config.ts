// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': process.env.CHARGEBACK_API ?? 'http://127.0.0.1:8000' },
  },
});
