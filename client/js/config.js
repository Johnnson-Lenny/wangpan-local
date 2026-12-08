(function (global) {
  'use strict';

  /**
   * Client runtime configuration.
   * When served directly by wangpan-local/server (http://<LAN-IP>:<PORT>),
   * apiBase stays empty ("") so all requests target the same server origin.
   */
  global.WangpanConfig = {
    apiBase: '',
  };
})(window);
