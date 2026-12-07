// Telegrams captured by the receiver from Techem and Wehrle meters (2026-12-07).
export const TELEGRAMS = {
  // T1, Techem smoke detector, manufacturer-specific CI 0xA0, driver tsd2.
  smokeDetector:
    '294468501926847176f0a0009f33853500608535008073000214006ba1007cb2008dc3009ed4000fe500',
  // T1, Techem heat cost allocator, CI 0xA2, unencrypted, driver fhkvdataiii.
  hcaPlain:
    '33446850531202029480a20f9f33d0017018e601118509b9122e3b003b2521070000000000000000000004100f032932426d393d',
  // C1, Techem heat cost allocator, short header CI 0x7A, AES-CBC (mode 5).
  hcaEncrypted:
    '294468502426010294087a93001025d80ecbf4a0352bbc0922360574028d5c0f0f39e0f7a7f8b52d2ae5',
  // C1, Wehrle water meter behind a Techem radio converter, long header CI 0x72, AES-CBC.
  waterLongHeader:
    '564468502601210152377255201140a85cfe0758004005ac8eaf0d6706e33677535cc5c38800c1c1010a042e8b290ac4e24a1a0db9a6a66e1b9f444953fc5bcf311a895d0b20caf030af570140338cfd4e26aa3bcce3e8',
};
