package com.cubereader.android

import android.app.Application
import com.cubereader.android.di.AppContainer

class CubeReaderApplication : Application() {
    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
    }
}
