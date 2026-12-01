# 容器镜像发布

发布 GitHub Release 时，Docker release 工作流从相应标签构建 linux/amd64 镜像、执行容器冒烟测试，并推送到当前仓库对应的 GHCR 包。标签需与根目录 package.json 的 releaseTag 一致，三个工作区包的版本需与根包一致。

首次发布后需要在 GitHub Packages 的包设置中确认公开可见性，才能匿名拉取。部署未发布的源码请运行 `docker compose build reader`，并沿用本地镜像名称 `cubereader-oss:local`。
