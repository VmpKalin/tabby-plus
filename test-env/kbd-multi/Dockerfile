FROM python:3.12-slim
RUN pip install --no-cache-dir asyncssh==2.19.0
COPY server.py host_key /srv/
RUN chmod 600 /srv/host_key
EXPOSE 22
CMD ["python", "/srv/server.py"]
