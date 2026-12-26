package com.tauritavern.client

import android.app.Activity
import androidx.core.content.ContextCompat
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class ProxyRules {
  lateinit var server: String
  lateinit var bypass: Array<String>
}

@InvokeArg
class SetProxyArgs {
  var proxy: ProxyRules? = null
}

@TauriPlugin
class PageProxyPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun setProxy(invoke: Invoke) {
    activity.runOnUiThread {
      try {
        val controller = ProxyController.getInstance()
        val executor = ContextCompat.getMainExecutor(activity)
        val applied = Runnable { invoke.resolve() }
        val proxy = invoke.parseArgs(SetProxyArgs::class.java).proxy
        if (proxy == null) {
          controller.clearProxyOverride(executor, applied)
        } else {
          val config = ProxyConfig.Builder().addProxyRule(proxy.server)
          proxy.bypass.forEach { config.addBypassRule(it) }
          controller.setProxyOverride(config.build(), executor, applied)
        }
      } catch (error: Exception) {
        invoke.reject(error.message)
      }
    }
  }
}
