// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import '@radix-ui/themes/styles.css';
import './styles.css';

import { Theme } from '@radix-ui/themes';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Theme accentColor="blue" grayColor="slate" radius="medium" scaling="95%">
      <App />
    </Theme>
  </StrictMode>,
);
