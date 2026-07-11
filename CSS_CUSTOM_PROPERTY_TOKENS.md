# CSS Custom Properties / Design Token System

## :root Variables (Base Theme - Customizable per Tenant)

```css
:root {
  /* Primary Brand Colors */
  --color-primary: #624185;
  --color-primary-light: #7d5a9e;
  --color-primary-dark: #4a2f66;
  
  /* Accent Colors */
  --color-accent: #FFA345;
  --color-accent-light: #ffb96a;
  
  /* Gradient Definitions */
  --gradient-hero: linear-gradient(135deg, var(--color-primary-dark) 0%, var(--color-primary) 50%, #8b5cf6 100%);
  --gradient-cta: linear-gradient(135deg, var(--color-accent) 0%, var(--color-primary) 100%);
  --gradient-surface: linear-gradient(180deg, #0f0a1a 0%, #1a0f2e 100%);
  
  /* Surface Colors */
  --color-bg: #0f0a1a;
  --color-surface: #1a1030;
  --color-surface-raised: #241540;
  --color-border: rgba(255,255,255,0.08);
  --color-border-accent: rgba(98,65,133,0.4);
  
  /* Text Colors */
  --color-text-primary: #ffffff;
  --color-text-secondary: rgba(255,255,255,0.7);
  --color-text-muted: rgba(255,255,255,0.4);
  
  /* Typography */
  --font-sans: 'Inter', system-ui, sans-serif;
  --font-arabic: 'Cairo', 'Tajawal', sans-serif;
  --font-display: 'Inter', system-ui, sans-serif;
  
  /* Spacing System (8px grid) */
  --space-0: 0px;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-7: 28px;
  --space-8: 32px;
  --space-9: 36px;
  --space-10: 40px;
  --space-11: 44px;
  --space-12: 48px;
  --space-14: 56px;
  --space-16: 64px;
  --space-20: 80px;
  --space-24: 96px;
  --space-32: 128px;
  
  /* Border Radius */
  --radius-sm: 4px;
  --radius-md: 8px;
  --radius-lg: 16px;
  --radius-xl: 24px;
  
  /* Shadows */
  --shadow-sm: 0 1px 3px rgba(0,0,0,0.1);
  --shadow-md: 0 4px 6px rgba(0,0,0,0.1);
  --shadow-lg: 0 10px 15px rgba(0,0,0,0.1);
  --shadow-xl: 0 20px 25px rgba(0,0,0,0.15);
  
  /* Transition Durations */
  --transition-fast: 150ms;
  --transition-normal: 300ms;
  --transition-slow: 500ms;
  
  /* Z-index Levels */
  --z-index-dropdown: 1000;
  --z-index-sticky: 1020;
  --z-index-fixed: 1030;
  --z-index-modal-backdrop: 1040;
  --z-index-modal: 1050;
  --z-index-popover: 1060;
  --z-index-tooltip: 1070;
  
  /* Animation Properties */
  --animation-duration-normal: 500ms;
  --animation-duration-slow: 800ms;
  --animation-easing-out: cubic-bezier(0.22, 1, 0.36, 1);
  --animation-easing-in-out: cubic-bezier(0.87, 0, 0.13, 1);
}

/* RTL-Specific Overrides (Applied when [dir="rtl"] on html element) */
[dir="rtl"] {
  /* Typography */
  --font-sans: 'Inter', system-ui, sans-serif;
  --font-arabic: 'Cairo', 'Tajawal', sans-serif;
  --font-display: 'Inter', system-ui, sans-serif;
  
  /* Line height improvement for Arabic readability */
  line-height: 1.8;
}

/* Component-Specific Theme Variables */

/* Navbar */
--navbar-height: 64px;
--navbar-bg-color: rgba(15, 10, 26, 0.8);
--navbar-bg-color-scrolled: rgba(15, 10, 26, 0.95);
--navbar-brand-size: 36px;

/* Hero Section */
--hero-min-height: 100vh;
--hero-padding-y: 80px;
--hero-padding-x: 24px;

/* Buttons */
--button-border-radius: 8px;
--button-font-weight: 700;
--button-px: 24px;
--button-py: 10px;
--button-primary-bg: var(--color-accent);
--button-primary-color: #1a1a1a;
--button-outline-border: 2px solid var(--color-accent);
--button-outline-color: var(--color-accent);

/* Cards */
--card-border-radius: 16px;
--card-shadow: 0 4px 12px rgba(0,0,0,0.1);
--card-hover-transform: translateY(-8px);
--card-transition: all 0.3s ease;

/* Stats */
--stat-value-font-size: 32px;
--stat-value-font-weight: 700;
--stat-label-font-size: 14px;
--stat-label-font-weight: 600;
```

## Usage in Components

### In CSS/SCSS:
```css
.my-component {
  background-color: var(--color-bg);
  color: var(--color-text-primary);
  padding: var(--space-6);
  border-radius: var(--radius-lg);
  margin-bottom: var(--space-8);
}

/* For typography */
h1 {
  font-family: var(--font-display);
  font-size: clamp(2rem, 5vw, 4rem);
  font-weight: 700;
  line-height: 1.2;
}

p {
  font-family: var(--font-sans);
  font-size: 1rem;
  line-height: 1.6;
  color: var(--color-text-secondary);
}

/* For directional properties (using logical properties) */
.element {
  margin-inline-start: var(--space-4);
  padding-inline-end: var(--space-3);
  text-align: start;
  border-inline-start: 2px solid var(--color-accent);
}

/* For animations */
.animated-element {
  animation-duration: var(--animation-duration-normal);
  animation-timing-function: var(--animation-easing-out);
}
```

### In JavaScript (for dynamic values):
```javascript
// Get CSS variable value
const primaryColor = getComputedStyle(document.documentElement)
  .getPropertyValue('--color-primary')
  .trim();

// Set CSS variable value
document.documentElement.style.setProperty('--color-primary', '#ff5733');
```

## Implementation in section-renderer.js

The current implementation uses these tokens by replacing placeholders:

```javascript
// In section-renderer.js, we replace:
// PRIMARY_PLACEHOLDER -> actual primary color value
// ACCENT_PLACEHOLDER -> actual accent color value

// The rest of the CSS custom properties are used directly in the BASE_SECTION_CSS template
const baseCss = BASE_SECTION_CSS
  .replace('PRIMARY_PLACEHOLDER', primaryColor)
  .replace('ACCENT_PLACEHOLDER', accentColor);
```

## How Tenants Override These Values

Tenants can override any of these variables through:
1. **Builder Interface**: Color pickers, font selectors, spacing controls in the right panel
2. **Custom CSS**: Through the override_css field on individual sections
3. **Global Theme Settings**: Through tenant-level theme configuration (future enhancement)

## Migration Path for Existing Themes

Existing installations that don't use CSS variables will continue to work because:
1. The fallback values are defined in the :root
2. Existing inline styles in content will take precedence
3. The system gracefully degrades to hard-coded values if variables aren't supported

## Browser Support
- CSS Custom Properties: Supported in all modern browsers (Chrome 49+, Firefox 31+, Safari 9.1+, Edge 15+)
- Fallback: The design ensures reasonable appearance even in older browsers due to sensible fallback values