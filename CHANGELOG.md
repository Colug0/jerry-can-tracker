# Changelog

## [0.3.0](https://github.com/Colug0/jerry-can-tracker/compare/v0.2.0...v0.3.0) (2026-12-17)


### Upgrade notes

* Nothing to set up. Fill levels and dates are kept.
* The webapp now only shows the levels of a set. Press **Edit** to change
  them and **Done** when finished; a set also locks itself after two minutes
  without use or when you leave the page.
* **Full** on a can that still holds fuel offers the can's own fill date, so
  topping up keeps the age of the fuel. **Fill all** offers the oldest date of
  the set when every can holds fuel, otherwise today.

### Features

* edit lock and keep date when topping up ([#6](https://github.com/Colug0/jerry-can-tracker/issues/6)) ([fcfaa2a](https://github.com/Colug0/jerry-can-tracker/commit/fcfaa2afe846ffa6f3baf77c3ca1fe57a8e73041))

## [0.2.0](https://github.com/Colug0/jerry-can-tracker/compare/v0.1.0...v0.2.0) (2026-12-11)


### Upgrade notes

* The Signal K server must run on Node.js 24 or later.
* Nothing to set up: the values are now sent again every 10 seconds. Change
  this under *Resend interval* in the plugin configuration, 0 turns it off.
* Cans that were full before this update have no fill date. Press **Full**
  and enter the day they were filled to see the age of their fuel.

### ⚠ BREAKING CHANGES

* require Node.js 24 or later

### Features

* require Node.js 24 or later ([3ff41dc](https://github.com/Colug0/jerry-can-tracker/commit/3ff41dccd289f7593ff1b4ecb50efe991cf691a6))
* resend values at a configurable interval ([3ff41dc](https://github.com/Colug0/jerry-can-tracker/commit/3ff41dccd289f7593ff1b4ecb50efe991cf691a6))
* show the age of the fuel in each can ([3ff41dc](https://github.com/Colug0/jerry-can-tracker/commit/3ff41dccd289f7593ff1b4ecb50efe991cf691a6))


### Bug Fixes

* **deps:** update typebox to 1.4.9 ([3ff41dc](https://github.com/Colug0/jerry-can-tracker/commit/3ff41dccd289f7593ff1b4ecb50efe991cf691a6))

## 0.1.0 (2026-11-18)


### Features

* allow numeric set ids ([#3](https://github.com/Colug0/jerry-can-tracker/issues/3)) ([3e6272b](https://github.com/Colug0/jerry-can-tracker/commit/3e6272b73d1eaef6c71314aa537881de5ef86a4a))
* track jerry can sets as tanks ([543844d](https://github.com/Colug0/jerry-can-tracker/commit/543844d1d32f2a58f45a3d6ebd24bdcd2563ccd2))


### Bug Fixes

* address initial review findings ([#2](https://github.com/Colug0/jerry-can-tracker/issues/2)) ([9309919](https://github.com/Colug0/jerry-can-tracker/commit/9309919f34c2ea7cef37cb8403b6dbecd8371045))
