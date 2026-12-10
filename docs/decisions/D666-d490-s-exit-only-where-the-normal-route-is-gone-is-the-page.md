### D666. D490's "exit only where the normal route is gone" is the page's choice; the exit counter can be raised by hand
- Date 2026-11-10 · Status: documented; **confirmed by the user 2026-11-10** · From H10's security review (Low 3) · Notes D618; D525 unchanged
- Decision: no API change: the API keeps admitting exit tokens wherever the contract accepts them (D525, the user's decision of 2026-11-09). `docs/security.md` and D618 say that D490's preference holds in the page only, and that someone driving the exit client by hand can raise the hourly exit counter (D487).

