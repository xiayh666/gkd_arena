FROM scratch
ADD runtime.tar.gz /
ENV HOME=/home/arena PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 WEBOTS_HOME=/usr/local/webots
USER 1000:1000
WORKDIR /arena
ENTRYPOINT ["/arena/arena-runtime","--config","/arena/deploy/native/platform.json","--state-directory","/state/runtime"]
