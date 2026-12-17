# ServiceFlow Design System

## Product direction

- Desktop: Modern SaaS foundations with Control Center information density for dispatchers and managers.
- Mobile: Friendly Workspace focused on field work, touch interaction and short task flows.
- Accent: teal.
- Density: balanced.
- Themes: light, dark and system.

## Theme behavior

The authenticated application offers a personal appearance preference in **My settings → Appearance**.
The preference is stored in the browser per user account under `serviceflow:theme:<user-id>`.
- Light always uses the light palette.
- Dark always uses the dark palette.
- System follows `prefers-color-scheme` and updates when the device setting changes.

No server-side account setting is required for this first implementation. The preference is local to the browser profile.

## Core tokens

Tokens are defined in `src/styles.css` as `--sf-*` custom properties.

| Area | Token family |
| --- | --- |
| Surfaces | `--sf-bg`, `--sf-surface`, `--sf-raised`, `--sf-muted-surface` |
| Text | `--sf-text`, `--sf-text-2`, `--sf-muted` |
| Borders | `--sf-border`, `--sf-border-strong` |
| Accent | `--sf-accent`, `--sf-accent-hover`, `--sf-accent-soft`, `--sf-accent-contrast` |
| Semantic states | `--sf-success-*`, `--sf-warning-*`, `--sf-danger-*`, `--sf-info-*` |
| Shape and depth | `--sf-r-*`, `--sf-shadow`, `--sf-shadow-lg` |
| Controls | `--sf-control` |

## Component principles

- Use one accent color for primary actions and selected navigation.
- Secondary actions remain neutral; destructive actions use the danger semantic color.
- Cards and panels share a restrained border, radius and shadow.
- Inputs, selects and buttons share a consistent control height and focus treatment.
- Status colors communicate meaning, not decoration.
- Desktop prioritizes overview, filtering and operational control.
- Mobile prioritizes the next action, readable cards and touch targets.
- Avoid hard-coded colors in new components; consume the design tokens.

## Responsive baseline

The current shared stylesheet applies touch-friendly control sizing and spacing at widths up to 700px. This is the foundation, not a substitute for completing and validating every dedicated mobile workflow.

## Validation still required

- Run the frontend TypeScript/Vite production build and the complete CI suite against the final design-system commit.
- Visually inspect representative desktop, small-laptop, iPhone Safari and Android Chrome screens in both themes.
- Check every legacy panel, dialog, table, chart and status component in dark mode; migrate remaining hard-coded colors to tokens as defects are found.
